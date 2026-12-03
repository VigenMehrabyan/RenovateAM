import type { UserRole } from '@db/enums';
import type { PasswordState } from './temp-password';

/**
 * Ответы раздела «Сотрудники» (docs/requirements/2026-12-admin-users-plan.md,
 * контракт §3.3). Хеша и пароля здесь нет ни при каких условиях.
 */

export type StaffRole = Exclude<UserRole, 'CLIENT'>;

export interface StaffMember {
  id: string;
  fullName: string;
  email: string;
  /** +374XXXXXXXX */
  phone: string;
  role: StaffRole;
  /** Пароль временный, ещё не сменён. */
  mustChangePassword: boolean;
  /** ISO, для подписи «до <дата>». */
  tempPasswordExpiresAt: string | null;
  /** По часам сервера. */
  tempPasswordExpired: boolean;
  /** Статус пароля по часам сервера: совпадает с тем, что ответит вход. */
  passwordState: PasswordState;
  /**
   * Исход последнего письма с временным паролем: true принято каналом,
   * false не принято, null письма не было или пароль уже не временный.
   */
  passwordEmailSent: boolean | null;
  createdAt: string;
  /** null у заведённых до раздела «Сотрудники». */
  createdBy: { id: string; fullName: string } | null;
  /** Строка самого владельца: «Это вы». */
  isSelf: boolean;
  /** Что можно сделать с записью. Решает сервер, сайт только показывает. */
  can: {
    edit: boolean;
    editEmail: boolean;
    resetPassword: boolean;
    changeRole: boolean;
    delete: boolean;
  };
}

export interface StaffListResponse {
  items: StaffMember[];
  assignableRoles: UserRole[];
  tempPasswordTtlHours: number;
}

export interface StaffDetailResponse {
  staff: StaffMember;
  assignableRoles: UserRole[];
  tempPasswordTtlHours: number;
}
