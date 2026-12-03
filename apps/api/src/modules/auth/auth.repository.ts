import { Injectable } from '@nestjs/common';
import { PrismaService } from '@common/prisma/prisma.service';
import type { PasswordResetToken, Prisma, RefreshToken, User, VerificationToken } from '@db';

/** Пароль выбран самим человеком: признаки временного пароля снимаются вместе. */
const OWN_PASSWORD = {
  mustChangePassword: false,
  tempPasswordExpiresAt: null,
  tempPasswordEmailSent: null,
} as const;

/**
 * Приватный репозиторий модуля auth. Владеет таблицами
 * users, verification_tokens, password_reset_tokens, refresh_tokens.
 */
@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  // --- users ---------------------------------------------------------------

  async createUser(data: Prisma.UserUncheckedCreateInput): Promise<User> {
    return this.prisma.user.create({ data });
  }

  async findUserByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  }

  async findUserById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async findUsersByIds(ids: string[]): Promise<User[]> {
    return this.prisma.user.findMany({ where: { id: { in: ids } } });
  }

  /** Удалённые сотрудники не находятся: их телефон обезличен и не их. */
  async findUsersByPhone(phone: string): Promise<User[]> {
    return this.prisma.user.findMany({
      where: { phone, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Проверка сессии сотрудника на каждом запросе: три колонки по первичному ключу. */
  async findSessionState(
    id: string,
  ): Promise<{ role: User['role']; deletedAt: Date | null; mustChangePassword: boolean } | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: { role: true, deletedAt: true, mustChangePassword: true },
    });
  }

  async listUsers(skip: number, take: number): Promise<{ items: User[]; total: number }> {
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({ skip, take, orderBy: { createdAt: 'desc' } }),
      this.prisma.user.count(),
    ]);
    return { items, total };
  }

  // --- verification --------------------------------------------------------

  async createVerificationToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<VerificationToken> {
    return this.prisma.verificationToken.create({ data: { userId, tokenHash, expiresAt } });
  }

  async findVerificationToken(tokenHash: string): Promise<VerificationToken | null> {
    return this.prisma.verificationToken.findUnique({ where: { tokenHash } });
  }

  async findLatestVerificationToken(userId: string): Promise<VerificationToken | null> {
    return this.prisma.verificationToken.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async countVerificationTokensSince(userId: string, since: Date): Promise<number> {
    return this.prisma.verificationToken.count({
      where: { userId, createdAt: { gte: since } },
    });
  }

  /**
   * Подтверждение e-mail: токен гасится, пользователь помечается
   * верифицированным, все прочие активные токены пользователя аннулируются.
   * Всё в одной транзакции.
   */
  async consumeVerificationToken(tokenId: string, userId: string, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.verificationToken.update({ where: { id: tokenId }, data: { usedAt: now } });
      await tx.verificationToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: now } });
    });
  }

  // --- восстановление пароля ----------------------------------------------

  async createPasswordResetToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<PasswordResetToken> {
    return this.prisma.passwordResetToken.create({ data: { userId, tokenHash, expiresAt } });
  }

  async findPasswordResetToken(tokenHash: string): Promise<PasswordResetToken | null> {
    return this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  }

  /**
   * Смена пароля по ссылке восстановления. Одной транзакцией:
   *  · новый хеш пароля; признак временного пароля, его срок и исход письма
   *    снимаются: пароль выбрал сам человек (К-Б.10);
   *  · использованная ссылка гасится;
   *  · прочие неиспользованные ссылки этого человека гасятся — письмо могло
   *    быть запрошено несколько раз, и живой должна остаться ни одна;
   *  · отзываются все активные refresh-токены: сессии, открытые старым
   *    паролем, умирают вместе с ним.
   *
   * Всё вместе, а не по шагам: пароль не может оказаться новым при живых
   * старых сессиях даже при падении процесса посередине.
   */
  async consumePasswordResetToken(
    tokenId: string,
    userId: string,
    passwordHash: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.update({ where: { id: tokenId }, data: { usedAt: now } });
      await tx.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.user.update({ where: { id: userId }, data: { passwordHash, ...OWN_PASSWORD } });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  /**
   * Смена своего пароля вошедшим пользователем (POST /auth/change-password).
   *
   * Одной транзакцией под блокировкой строки: хеш сверяется с тем, по которому
   * сервис проверил текущий пароль. Если между проверкой и записью владелец
   * выпустил новый временный пароль, хеш уже другой, и смена отклоняется:
   * иначе старый временный пароль пережил бы перегенерацию (К-В.4).
   *
   * Новый хеш, признак временного пароля снят, все refresh-токены отозваны,
   * неиспользованные ссылки восстановления погашены.
   *
   * @returns false, если хеш успел смениться.
   */
  async changeOwnPassword(
    userId: string,
    expectedHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ password_hash: string }>>`
        SELECT "password_hash" FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE`;
      if (locked[0]?.password_hash !== expectedHash) return false;
      await tx.user.update({ where: { id: userId }, data: { passwordHash, ...OWN_PASSWORD } });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });
      return true;
    });
  }

  // --- refresh -------------------------------------------------------------

  async createRefreshToken(data: Prisma.RefreshTokenUncheckedCreateInput): Promise<RefreshToken> {
    return this.prisma.refreshToken.create({ data });
  }

  async findRefreshToken(tokenHash: string): Promise<RefreshToken | null> {
    return this.prisma.refreshToken.findUnique({ where: { tokenHash } });
  }

  async revokeRefreshToken(id: string, now: Date): Promise<void> {
    await this.prisma.refreshToken.update({ where: { id }, data: { revokedAt: now } });
  }

  /** Отзыв всей цепочки ротации — реакция на повторное использование токена. */
  async revokeRefreshFamily(familyId: string, now: Date): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async revokeAllUserRefreshTokens(userId: string, now: Date): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
  }
}
