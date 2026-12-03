import { SetMetadata } from '@nestjs/common';

export const ALLOW_PENDING_PASSWORD_CHANGE_KEY = 'allowPendingPasswordChange';

/**
 * Обработчик доступен пользователю, который ещё не сменил временный пароль
 * (docs/requirements/2026-12-admin-users-plan.md, Р-4).
 *
 * Стоит ровно на двух обработчиках: `GET /auth/me` и `POST /auth/change-password`.
 * Всё остальное непубличное PasswordChangeGuard закрывает ответом
 * `403 PASSWORD_CHANGE_REQUIRED`. Ставится только на метод: декоратор на
 * классе открыл бы и методы, добавленные в него завтра.
 */
export const AllowWithPendingPasswordChange = (): MethodDecorator =>
  SetMetadata(ALLOW_PENDING_PASSWORD_CHANGE_KEY, true);
