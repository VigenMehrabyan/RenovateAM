import type { Locale, UserRole } from '@db/enums';

/** DI-токен публичного сервиса модуля auth. */
export const AUTH_PUBLIC_SERVICE = 'AUTH_PUBLIC_SERVICE';

/** Профиль пользователя без пароля и служебных полей. */
export interface PublicUser {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  address: string;
  role: UserRole;
  locale: Locale;
  emailVerified: boolean;
  /**
   * Сотрудник удалён (мягко): строка осталась ради имени в журналах, контакты
   * обезличены. Журнал статусов показывает сотрудникам пометку «удалён».
   */
  deleted: boolean;
}

/**
 * Состояние учётной записи для проверки сессии сотрудника на каждом запросе
 * (docs/requirements/2026-12-admin-users-plan.md, Р-5).
 */
export interface SessionState {
  role: UserRole;
  deleted: boolean;
  mustChangePassword: boolean;
}

export interface AuthPublicService {
  getUserById(userId: string): Promise<PublicUser | null>;
  /**
   * Роль, удалённость и признак временного пароля одним чтением по ключу.
   * `null`, если строки нет. Вызывает JwtAuthGuard только для сотрудников.
   */
  getSessionState(userId: string): Promise<SessionState | null>;
  /** Гейт на отправку заявки и загрузку файлов (US-2). */
  isEmailVerified(userId: string): Promise<boolean>;
  /** Дедупликация заявок по телефону в админке (MVP §7). Удалённых не находит. */
  findUserIdsByPhone(phone: string): Promise<string[]>;
  /** Пакетное чтение профилей — для очереди сметчика. */
  getUsersByIds(userIds: string[]): Promise<PublicUser[]>;
  /** Список пользователей для админки. */
  listUsers(
    page: number,
    pageSize: number,
  ): Promise<{ items: PublicUser[]; total: number; page: number; pageSize: number }>;
}
