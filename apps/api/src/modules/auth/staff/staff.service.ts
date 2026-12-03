import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { hasPermission, type Permission } from '@common/auth/permissions';
import { AppException } from '@common/errors/app.exception';
import { ErrorCode, type ApiErrorDetail } from '@common/errors/error-codes';
import { isUniqueViolationOf } from '@common/prisma/prisma-errors';
import type { Actor } from '@common/types/auth-user';
import { CONFIG, type AppConfig } from '@config';
import { AdminActionTarget, AdminActionType, Locale, UserRole } from '@db/enums';
import type { User } from '@db';
import {
  AUDIT_PUBLIC_SERVICE,
  type AuditDetails,
  type AuditPublicService,
} from '@modules/audit/public';
import {
  NOTIFICATIONS_PUBLIC_SERVICE,
  type NotificationsPublicService,
} from '@modules/notifications/public';
import { BCRYPT_COST } from '../credential-rules';
import type { CreateStaffDto } from './dto/create-staff.dto';
import type { UpdateStaffDto } from './dto/update-staff.dto';
import { ASSIGNABLE_ROLES } from './staff-roles';
import {
  DELETED_ADDRESS,
  DELETED_PHONE,
  EMAIL_UNIQUE_INDEX,
  STAFF_PHONE_UNIQUE_INDEX,
  StaffRepository,
  deletedEmail,
  type StaffTx,
} from './staff.repository';
import type { StaffDetailResponse, StaffListResponse, StaffMember, StaffRole } from './staff.types';
import {
  TEMP_PASSWORD_TTL_HOURS,
  TEMP_PASSWORD_TTL_MS,
  generateTemporaryPassword,
  isTempPasswordExpired,
  passwordStateOf,
} from './temp-password';

/** Поля правки, которые попадают в журнал именами, без значений (К-Г.7). */
type StaffField = 'fullName' | 'email' | 'phone';
const STAFF_FIELDS: readonly StaffField[] = ['fullName', 'email', 'phone'];

/** Адрес в обязательной колонке: форма его не спрашивает, как у сида (К-А.11). */
const STAFF_ADDRESS = 'Yerevan';

/**
 * Раздел «Сотрудники» (docs/requirements/2026-12-admin-users-plan.md, Р-2...Р-8).
 *
 * Порядок проверок в каждом действии (Р-8): право (guard), тело (pipe),
 * цель (404), «над собой» (403 SELF_ACTION_FORBIDDEN), чужой владелец
 * (403 SUPER_ADMIN_PROTECTED), роль (422 ROLE_NOT_ASSIGNABLE), занятость (409).
 * Проверки идут под блокировкой строки, поэтому их не обойти гонкой.
 *
 * Временный пароль живёт в одной локальной переменной метода от генерации до
 * `notifications.send` и больше никуда не передаётся: ни в ответ, ни в лог,
 * ни в журнал действий (К-Б.2, К-Б.3).
 */
@Injectable()
export class StaffService {
  private readonly logger = new Logger(StaffService.name);

  constructor(
    private readonly repository: StaffRepository,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(NOTIFICATIONS_PUBLIC_SERVICE)
    private readonly notifications: NotificationsPublicService,
    @Inject(AUDIT_PUBLIC_SERVICE) private readonly audit: AuditPublicService,
    @Inject(ASSIGNABLE_ROLES) private readonly assignableRoles: readonly UserRole[],
  ) {}

  // --- чтение ---------------------------------------------------------------

  async list(actor: Actor): Promise<StaffListResponse> {
    const users = await this.repository.listStaff();
    const members = await this.toMembers(users, actor);
    return {
      items: members,
      assignableRoles: [...this.assignableRoles],
      tempPasswordTtlHours: TEMP_PASSWORD_TTL_HOURS,
    };
  }

  async detail(id: string, actor: Actor): Promise<StaffDetailResponse> {
    const user = await this.repository.findById(id);
    if (!isActiveStaff(user)) throw notFound();
    return {
      staff: await this.toMember(user, actor),
      assignableRoles: [...this.assignableRoles],
      tempPasswordTtlHours: TEMP_PASSWORD_TTL_HOURS,
    };
  }

  // --- создание -------------------------------------------------------------

  async create(
    dto: CreateStaffDto,
    actor: Actor,
  ): Promise<{ staff: StaffMember; passwordEmailSent: boolean }> {
    const role = this.assignableRole(dto.role);
    const [emailTaken, phoneTaken] = await Promise.all([
      this.repository.isEmailTaken(dto.email),
      this.repository.isPhoneTakenByStaff(dto.phone),
    ]);
    throwIfTaken(emailTaken, phoneTaken);

    const password = generateTemporaryPassword();
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + TEMP_PASSWORD_TTL_MS);

    let user: User;
    try {
      user = await this.repository.create({
        fullName: dto.fullName,
        email: dto.email,
        phone: dto.phone,
        address: STAFF_ADDRESS,
        passwordHash,
        role,
        locale: Locale.RU,
        // Владелец поручился за адрес: без подтверждения сотрудник не смог
        // бы прикладывать файлы в обсуждение (К-А.11).
        emailVerifiedAt: now,
        mustChangePassword: true,
        tempPasswordExpiresAt: expiresAt,
        createdById: actor.id,
      });
    } catch (error) {
      // Гонка двух созданий: проверка выше прошла у обоих, уникальность
      // держит база (К-А.8).
      throw this.conflictFromIndex(error) ?? error;
    }

    const sent = await this.sendPassword('STAFF_INVITE', user, password, expiresAt);
    await this.repository.recordEmailOutcome(user.id, passwordHash, sent);

    await this.record(actor, AdminActionType.STAFF_CREATE, user.id, {
      role,
      passwordEmailSent: sent,
    });
    this.logger.log(`event=staff_created staff=${user.id} by=${actor.id} emailAccepted=${sent}`);
    return { staff: await this.reload(user.id, actor), passwordEmailSent: sent };
  }

  // --- правка ---------------------------------------------------------------

  async update(id: string, dto: UpdateStaffDto, actor: Actor): Promise<{ staff: StaffMember }> {
    const requested = STAFF_FIELDS.filter(
      (field) => dto[field] !== undefined && dto[field] !== null,
    );
    if (requested.length === 0) {
      throw new AppException(422, ErrorCode.VALIDATION_FAILED, 'Nothing to update', {
        details: [{ field: 'body', code: 'EMPTY' }],
      });
    }

    let changed: StaffField[];
    try {
      changed = await this.repository.mutate(id, async (current, tx) => {
        const target = this.checkTarget(current, actor, {
          // Своя почта: опечатка отрезала бы владельцу восстановление пароля
          // (К-Г.5). Запрещён сам ключ в теле, а не только новое значение.
          selfForbidden: requested.includes('email'),
        });
        const diff = requested.filter((field) => dto[field] !== target[field]);
        if (diff.length === 0) return diff;

        const emailChanged = diff.includes('email');
        const phoneChanged = diff.includes('phone');
        throwIfTaken(
          emailChanged && (await tx.emailTakenByOther(dto.email!)),
          phoneChanged && (await tx.phoneTakenByOtherStaff(dto.phone!)),
        );

        await tx.update({
          ...(diff.includes('fullName') ? { fullName: dto.fullName! } : {}),
          ...(emailChanged ? { email: dto.email! } : {}),
          ...(phoneChanged ? { phone: dto.phone! } : {}),
        });
        if (emailChanged) {
          // Вход теперь только по новой почте. Сессии и ссылки из старого
          // ящика гаснут вместе с ней; пароль и флаг смены не меняются (К-Г.3).
          await tx.revokeSessions();
          await tx.consumeResetLinks();
          await tx.consumeVerificationLinks();
        }
        return diff;
      });
    } catch (error) {
      throw this.conflictFromIndex(error) ?? error;
    }

    if (changed.length > 0) {
      await this.record(actor, AdminActionType.STAFF_UPDATE, id, { fields: changed });
      this.logger.log(`event=staff_updated staff=${id} by=${actor.id} fields=${changed.join(',')}`);
    }
    return { staff: await this.reload(id, actor) };
  }

  // --- роль -----------------------------------------------------------------

  async changeRole(
    id: string,
    requestedRole: string,
    actor: Actor,
  ): Promise<{ staff: StaffMember; changed: boolean }> {
    const result = await this.repository.mutate(id, async (current, tx) => {
      const target = this.checkTarget(current, actor, { selfForbidden: true });
      const role = this.assignableRole(requestedRole);
      if (role === target.role) return null;
      await tx.update({ role });
      // Новая роль действует со следующим входом; понижение рвёт открытую
      // сессию сразу (JwtAuthGuard сверяет права с базой), повышение нет.
      await tx.revokeSessions();
      return { from: target.role, to: role };
    });

    if (result) {
      await this.record(actor, AdminActionType.STAFF_ROLE_CHANGE, id, result);
      this.logger.log(
        `event=staff_role_changed staff=${id} by=${actor.id} from=${result.from} to=${result.to}`,
      );
    }
    return { staff: await this.reload(id, actor), changed: result !== null };
  }

  // --- новый временный пароль -----------------------------------------------

  async resetPassword(
    id: string,
    actor: Actor,
  ): Promise<{ staff: StaffMember; passwordEmailSent: boolean }> {
    const password = generateTemporaryPassword();
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

    const { user, expiresAt } = await this.repository.mutate(id, async (current, tx) => {
      this.checkTarget(current, actor, { selfForbidden: true });
      const expires = new Date(Date.now() + TEMP_PASSWORD_TTL_MS);
      const updated = await tx.update({
        passwordHash,
        mustChangePassword: true,
        tempPasswordExpiresAt: expires,
        tempPasswordEmailSent: null,
      });
      // Старый пароль, сессии и ссылки из писем гаснут в той же транзакции:
      // ни одна из них не должна пережить новый пароль (К-В.3).
      await tx.revokeSessions();
      await tx.consumeResetLinks();
      await tx.consumeVerificationLinks();
      return { user: updated, expiresAt: expires };
    });

    const sent = await this.sendPassword('STAFF_TEMP_PASSWORD', user, password, expiresAt);
    await this.repository.recordEmailOutcome(id, passwordHash, sent);

    await this.record(actor, AdminActionType.STAFF_PASSWORD_RESET, id, { passwordEmailSent: sent });
    this.logger.log(`event=staff_password_reset staff=${id} by=${actor.id} emailAccepted=${sent}`);
    return { staff: await this.reload(id, actor), passwordEmailSent: sent };
  }

  // --- удаление -------------------------------------------------------------

  /**
   * Мягкое удаление (Р-6): строка остаётся ради имени в журналах, контакты
   * обезличиваются, вход закрыт. Ни одна строка заявок, смет, обсуждений,
   * файлов и журнала не меняется: каскады не срабатывают.
   */
  async remove(id: string, actor: Actor): Promise<void> {
    // Хеш случайных 32 байт: формат валиден, значение не знает никто.
    const unknownHash = await bcrypt.hash(randomBytes(32).toString('base64'), BCRYPT_COST);

    const role = await this.repository.mutate(id, async (current, tx) => {
      const target = this.checkTarget(current, actor, { selfForbidden: true });
      await tx.update({
        deletedAt: new Date(),
        email: deletedEmail(id),
        phone: DELETED_PHONE,
        address: DELETED_ADDRESS,
        passwordHash: unknownHash,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        tempPasswordEmailSent: null,
      });
      await tx.revokeSessions();
      await tx.consumeResetLinks();
      await tx.consumeVerificationLinks();
      return target.role;
    });

    await this.record(actor, AdminActionType.STAFF_DELETE, id, { role });
    this.logger.log(`event=staff_deleted staff=${id} by=${actor.id}`);
  }

  // --- общее ----------------------------------------------------------------

  /**
   * Цель действия: шаги 3-5 порядка проверок (Р-8). Возвращает строку,
   * уже проверенную на «действующий сотрудник».
   */
  private checkTarget(
    current: User | null,
    actor: Actor,
    options: { selfForbidden: boolean },
  ): User {
    if (!isActiveStaff(current)) throw notFound();
    const self = current.id === actor.id;
    if (self && options.selfForbidden) {
      throw new AppException(
        403,
        ErrorCode.SELF_ACTION_FORBIDDEN,
        'This action is not allowed on your own account',
      );
    }
    if (!self && current.role === UserRole.SUPER_ADMIN) {
      throw new AppException(
        403,
        ErrorCode.SUPER_ADMIN_PROTECTED,
        'Another super admin account cannot be changed',
      );
    }
    return current;
  }

  /** Роль из тела: только из ASSIGNABLE_STAFF_ROLES, иначе 422 (К-А.9, К-Д.1). */
  private assignableRole(role: string): UserRole {
    const found = this.assignableRoles.find((candidate) => candidate === role);
    if (!found) {
      throw new AppException(422, ErrorCode.ROLE_NOT_ASSIGNABLE, 'Role cannot be assigned', {
        details: [{ field: 'role', code: 'NOT_ASSIGNABLE' }],
      });
    }
    return found;
  }

  /**
   * Письмо с временным паролем самому сотруднику. Пароль уходит в событие
   * уведомлений и больше никуда; тело письма модуль уведомлений в лог не
   * пишет. В лог идут событие, id и текст отказа провайдера.
   */
  private async sendPassword(
    type: 'STAFF_INVITE' | 'STAFF_TEMP_PASSWORD',
    user: User,
    temporaryPassword: string,
    expiresAt: Date,
  ): Promise<boolean> {
    const delivery = await this.notifications.send({
      type,
      to: user.email,
      locale: user.locale,
      fullName: user.fullName,
      role: user.role,
      login: user.email,
      temporaryPassword,
      expiresAt,
      loginLink: `${this.config.appUrl}/login`,
    });
    if (!delivery.accepted) {
      this.logger.error(
        `event=staff_temp_password_email_failed staff=${user.id} error=${delivery.error ?? 'unknown'}`,
      );
    }
    return delivery.accepted;
  }

  /** Строка журнала: только id, роли, имена полей и исход письма (К-А.14). */
  private async record(
    actor: Actor,
    action: AdminActionType,
    targetId: string,
    details: AuditDetails,
  ): Promise<void> {
    await this.audit.record({
      actorId: actor.id,
      actorRole: actor.role,
      action,
      targetType: AdminActionTarget.STAFF_USER,
      targetId,
      targetNumber: null,
      operationId: randomUUID(),
      operationSize: 1,
      details,
    });
  }

  /** Гонка уникальности: какой индекс отказал, то и занято (К-А.8, К-Г.8). */
  private conflictFromIndex(error: unknown): AppException | null {
    if (isUniqueViolationOf(error, EMAIL_UNIQUE_INDEX)) return conflict(true, false);
    if (isUniqueViolationOf(error, STAFF_PHONE_UNIQUE_INDEX)) return conflict(false, true);
    return null;
  }

  private async reload(id: string, actor: Actor): Promise<StaffMember> {
    const user = await this.repository.findById(id);
    if (!user) throw notFound();
    return this.toMember(user, actor);
  }

  private async toMember(user: User, actor: Actor): Promise<StaffMember> {
    const [member] = await this.toMembers([user], actor);
    return member!;
  }

  private async toMembers(users: User[], actor: Actor): Promise<StaffMember[]> {
    const creatorIds = [
      ...new Set(users.map((user) => user.createdById).filter((id): id is string => id !== null)),
    ];
    const creators = new Map(
      (await this.repository.findNames(creatorIds)).map((row) => [row.id, row]),
    );
    const now = new Date();
    return users.map((user) => {
      const creator = user.createdById ? creators.get(user.createdById) : undefined;
      return {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        role: user.role as StaffRole,
        mustChangePassword: user.mustChangePassword,
        tempPasswordExpiresAt: user.tempPasswordExpiresAt?.toISOString() ?? null,
        tempPasswordExpired: isTempPasswordExpired(user, now),
        passwordState: passwordStateOf(user, now),
        passwordEmailSent: user.tempPasswordEmailSent,
        createdAt: user.createdAt.toISOString(),
        createdBy: creator ? { id: creator.id, fullName: creator.fullName } : null,
        isSelf: user.id === actor.id,
        can: canOn(user, actor),
      };
    });
  }
}

/** Действующий сотрудник: есть, не клиент, не удалён. Остальное 404 (К-Г.6, К-Е.8). */
function isActiveStaff(user: User | null): user is User {
  return user !== null && user.role !== UserRole.CLIENT && user.deletedAt === null;
}

/**
 * Что можно сделать с записью (контракт §3.3). Сервер проверяет то же
 * самое независимо, `can` только подсказка сайту.
 */
function canOn(user: User, actor: Actor): StaffMember['can'] {
  const self = user.id === actor.id;
  const foreignOwner = !self && user.role === UserRole.SUPER_ADMIN;
  const may = (permission: Permission): boolean => hasPermission(actor, permission);
  const onOther = !self && !foreignOwner;
  return {
    edit: !foreignOwner && may('staff.update'),
    editEmail: onOther && may('staff.update'),
    resetPassword: onOther && may('staff.password.reset'),
    changeRole: onOther && may('staff.role.change'),
    delete: onOther && may('staff.delete'),
  };
}

function notFound(): AppException {
  return new AppException(404, ErrorCode.NOT_FOUND, 'Staff member not found');
}

function throwIfTaken(emailTaken: boolean, phoneTaken: boolean): void {
  if (emailTaken || phoneTaken) throw conflict(emailTaken, phoneTaken);
}

/**
 * 409 по занятым полям. Почта занята: код EMAIL_ALREADY_REGISTERED, в
 * details оба поля, если занят и телефон; иначе PHONE_ALREADY_USED.
 */
function conflict(emailTaken: boolean, phoneTaken: boolean): AppException {
  const details: ApiErrorDetail[] = [
    ...(emailTaken ? [{ field: 'email', code: 'TAKEN' }] : []),
    ...(phoneTaken ? [{ field: 'phone', code: 'TAKEN' }] : []),
  ];
  return emailTaken
    ? new AppException(409, ErrorCode.EMAIL_ALREADY_REGISTERED, 'Email is already registered', {
        details,
      })
    : new AppException(409, ErrorCode.PHONE_ALREADY_USED, 'Phone belongs to another staff member', {
        details,
      });
}

export type { StaffTx };
