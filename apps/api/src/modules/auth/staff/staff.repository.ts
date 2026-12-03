import { Injectable } from '@nestjs/common';
import { PrismaService } from '@common/prisma/prisma.service';
import { UserRole } from '@db/enums';
import type { Prisma, User } from '@db';

/** Телефон удалённого сотрудника: кода оператора 00 нет, формат колонки сохраняется. */
export const DELETED_PHONE = '+37400000000';
/** Адрес удалённого: колонка обязательна, настоящий адрес не хранится. */
export const DELETED_ADDRESS = 'deleted';
/** Обезличенная почта удалённого: уникальна по id, прежний адрес свободен сразу (К-Е.3). */
export function deletedEmail(id: string): string {
  return `deleted-${id}@deleted.invalid`;
}

/** Имя индексов из миграций: по ним различается, что именно занято при гонке. */
export const EMAIL_UNIQUE_INDEX = 'users_email_key';
export const STAFF_PHONE_UNIQUE_INDEX = 'users_staff_phone_key';

/**
 * Операции над строкой сотрудника внутри транзакции, пока строка
 * заблокирована (`FOR UPDATE`). Проверки и их порядок решает сервис, здесь
 * только чтение и запись.
 */
export interface StaffTx {
  update(data: Prisma.UserUncheckedUpdateInput): Promise<User>;
  /** Отзыв всех неотозванных refresh-токенов: сессии умирают при следующем обновлении. */
  revokeSessions(): Promise<void>;
  /** Гашение неиспользованных ссылок восстановления пароля. */
  consumeResetLinks(): Promise<void>;
  /** Гашение неиспользованных ссылок подтверждения почты. */
  consumeVerificationLinks(): Promise<void>;
  /** Почта занята кем угодно, кроме этого человека (клиентом тоже). */
  emailTakenByOther(email: string): Promise<boolean>;
  /** Телефон у другого действующего сотрудника. */
  phoneTakenByOtherStaff(phone: string): Promise<boolean>;
}

/**
 * Репозиторий раздела «Сотрудники». Таблицы users, refresh_tokens,
 * password_reset_tokens, verification_tokens принадлежат модулю auth, и
 * раздел живёт в нём же (план, Р-2).
 */
@Injectable()
export class StaffRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Действующие сотрудники: новые сверху, при равной дате по id (К-А.3). */
  async listStaff(): Promise<User[]> {
    return this.prisma.user.findMany({
      where: { role: { not: UserRole.CLIENT }, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /** Имена для поля «кем создан». Удалённые тоже: имя остаётся в истории. */
  async findNames(ids: string[]): Promise<Array<{ id: string; fullName: string }>> {
    if (ids.length === 0) return [];
    return this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, fullName: true },
    });
  }

  async isEmailTaken(email: string): Promise<boolean> {
    return (await this.prisma.user.count({ where: { email } })) > 0;
  }

  async isPhoneTakenByStaff(phone: string): Promise<boolean> {
    const count = await this.prisma.user.count({
      where: { phone, role: { not: UserRole.CLIENT }, deletedAt: null },
    });
    return count > 0;
  }

  async create(data: Prisma.UserUncheckedCreateInput): Promise<User> {
    return this.prisma.user.create({ data });
  }

  /**
   * Исход письма с временным паролем. Пишется отдельным UPDATE после
   * отправки (письмо уходит после коммита) и только если пароль всё ещё
   * тот, о котором письмо: иначе исход старого письма затёр бы исход нового
   * при двух быстрых перегенерациях, а после смены пароля нарушил бы CHECK.
   */
  async recordEmailOutcome(id: string, passwordHash: string, sent: boolean): Promise<void> {
    await this.prisma.user.updateMany({
      where: { id, passwordHash, mustChangePassword: true },
      data: { tempPasswordEmailSent: sent },
    });
  }

  /**
   * Действие над сотрудником одной транзакцией под блокировкой строки.
   *
   * `fn` получает строку, прочитанную уже под блокировкой (или `null`, если
   * её нет), и операции транзакции. Исключение из `fn` откатывает всё.
   */
  async mutate<T>(id: string, fn: (current: User | null, tx: StaffTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id } });
      const now = new Date();
      const ops: StaffTx = {
        update: (data) => tx.user.update({ where: { id }, data }),
        revokeSessions: async () => {
          await tx.refreshToken.updateMany({
            where: { userId: id, revokedAt: null },
            data: { revokedAt: now },
          });
        },
        consumeResetLinks: async () => {
          await tx.passwordResetToken.updateMany({
            where: { userId: id, usedAt: null },
            data: { usedAt: now },
          });
        },
        consumeVerificationLinks: async () => {
          await tx.verificationToken.updateMany({
            where: { userId: id, usedAt: null },
            data: { usedAt: now },
          });
        },
        emailTakenByOther: async (email) =>
          (await tx.user.count({ where: { email, id: { not: id } } })) > 0,
        phoneTakenByOtherStaff: async (phone) =>
          (await tx.user.count({
            where: { phone, id: { not: id }, role: { not: UserRole.CLIENT }, deletedAt: null },
          })) > 0,
      };
      return fn(current, ops);
    });
  }
}
