import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ALLOW_PENDING_PASSWORD_CHANGE_KEY } from '../decorators/allow-pending-password-change.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import type { AuthUser } from '../types/auth-user';

/**
 * Глобальный guard обязательной смены пароля (план, Р-4; К-Б.7).
 *
 * Стоит между JwtAuthGuard и PermissionsGuard. Признак `mustChangePassword`
 * JwtAuthGuard читает из базы на каждом запросе сотрудника, поэтому выпуск
 * нового временного пароля закрывает открытую вкладку сразу, а смена пароля
 * сразу её открывает.
 *
 * Механизм отдельный от прав: пустой набор прав не закрыл бы эндпоинты без
 * @RequirePermissions (кабинет, файлы, повторное письмо).
 *
 * Публичные эндпоинты (расчёт, виджет чата, вход, refresh, logout) работают
 * как у посетителя: пользователь с флагом снимается с запроса, и обработчик
 * видит анонима, а не сотрудника с временным паролем.
 */
@Injectable()
export class PasswordChangeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const user = request.user;
    if (!user?.mustChangePassword) return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      delete request.user;
      return true;
    }

    const allowed = this.reflector.get<boolean>(
      ALLOW_PENDING_PASSWORD_CHANGE_KEY,
      context.getHandler(),
    );
    if (allowed) return true;

    throw new AppException(
      403,
      ErrorCode.PASSWORD_CHANGE_REQUIRED,
      'Temporary password must be changed first',
    );
  }
}
