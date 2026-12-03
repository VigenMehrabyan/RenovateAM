import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Permission } from '../auth/permissions';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import type { AuthUser } from '../types/auth-user';

/**
 * Глобальный guard прав. Идёт после JwtAuthGuard: тот кладёт в запрос
 * пользователя вместе с правами, вычисленными по роли из токена.
 *
 * Эндпоинт без @RequirePermissions не ограничен правами (его по-прежнему
 * закрывает JwtAuthGuard). Нет хотя бы одного права из списка: 403 FORBIDDEN.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndMerge<Permission[]>(PERMISSIONS_KEY, [
      context.getClass(),
      context.getHandler(),
    ]);
    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const user = request.user;
    if (!user) {
      throw new AppException(401, ErrorCode.INVALID_CREDENTIALS, 'Authentication required');
    }
    const missing = required.filter((permission) => !user.permissions.includes(permission));
    if (missing.length > 0) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Insufficient permissions');
    }
    return true;
  }
}
