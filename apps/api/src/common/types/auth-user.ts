import type { UserRole } from '@db/enums';
import type { Permission } from '../auth/permissions';

/** Пользователь, извлечённый из access-токена и положенный в request. */
export interface AuthUser {
  id: string;
  role: UserRole;
  emailVerified: boolean;
  /**
   * Права по роли из токена и таблице ROLE_PERMISSIONS. Вычисляются на
   * каждый запрос, в токен не пишутся.
   */
  permissions: readonly Permission[];
  /**
   * Пароль временный, ещё не сменён. У сотрудников читается из базы на каждом
   * запросе (JwtAuthGuard), в токен не пишется; у клиентов всегда false.
   */
  mustChangePassword: boolean;
}

/**
 * Кто выполняет действие. Идёт во все публичные методы модулей, где важно
 * «можно ли»: решение принимается по правам, роль остаётся снимком для
 * журналов (кто писал сообщение, кто архивировал).
 */
export interface Actor {
  id: string;
  role: UserRole;
  permissions: readonly Permission[];
}

/** Актор из пользователя запроса. */
export function toActor(user: AuthUser): Actor {
  return { id: user.id, role: user.role, permissions: user.permissions };
}

/** Payload access-токена. */
export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  emailVerified: boolean;
  jti: string;
}
