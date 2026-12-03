import { CanActivate, ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { AUTH_PUBLIC_SERVICE, type AuthPublicService } from '@modules/auth/public';
import { CONFIG, type AppConfig } from '../../config/configuration';
import { permissionsForRole, ROLE_PERMISSIONS, type RolePermissionMap } from '../auth/permissions';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import type { AccessTokenPayload, AuthUser } from '../types/auth-user';

/**
 * Глобальный guard: без валидного access-токена закрыто всё,
 * кроме эндпоинтов, помеченных @Public().
 *
 * Права пользователя вычисляются здесь же, по роли из токена и таблице
 * ROLE_PERMISSIONS, и кладутся в request.user. В токене их нет (К-П5.5).
 *
 * Сотрудник (у роли токена есть права) сверяется с базой на КАЖДОМ запросе
 * (docs/requirements/2026-12-admin-users-plan.md, Р-5): удалённый или
 * понижённый теряет доступ сразу, а не через 15 минут жизни токена. Одно
 * чтение по первичному ключу; кеша нет намеренно, он вернул бы это окно.
 * Клиент (пустой набор прав) в базу не ходит: для него ничего не меняется.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(ROLE_PERMISSIONS) private readonly rolePermissions: RolePermissionMap,
    @Inject(AUTH_PUBLIC_SERVICE) private readonly auth: AuthPublicService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = extractBearer(request);

    if (!token) {
      if (isPublic) return true;
      throw new AppException(401, ErrorCode.INVALID_CREDENTIALS, 'Authentication required');
    }

    let payload: AccessTokenPayload;
    try {
      payload = this.jwt.verify<AccessTokenPayload>(token, {
        secret: this.config.jwt.accessSecret,
      });
    } catch (error) {
      if (isPublic) return true;
      const expired = error instanceof Error && error.name === 'TokenExpiredError';
      throw new AppException(
        401,
        expired ? ErrorCode.ACCESS_TOKEN_EXPIRED : ErrorCode.INVALID_CREDENTIALS,
        expired ? 'Access token expired' : 'Invalid access token',
      );
    }

    const permissions = permissionsForRole(this.rolePermissions, payload.role);
    let mustChangePassword = false;

    if (permissions.length > 0) {
      const session = await this.checkStaffSession(payload.sub, permissions);
      if (!session.ok) {
        this.logger.warn(
          `event=staff_session_rejected user=${payload.sub} reason=${session.reason}`,
        );
        // На публичном эндпоинте отвергнутый токен ведёт себя как невалидный:
        // запрос идёт анонимно.
        if (isPublic) return true;
        throw new AppException(401, ErrorCode.INVALID_CREDENTIALS, 'Session is no longer valid');
      }
      mustChangePassword = session.mustChangePassword;
    }

    request.user = {
      id: payload.sub,
      role: payload.role,
      emailVerified: payload.emailVerified,
      // Права по роли ТОКЕНА: повышение в базе действует со следующего токена.
      permissions,
      mustChangePassword,
    };
    return true;
  }

  /**
   * Сверка сотрудника с базой. Права роли токена обязаны входить в права роли
   * из базы: понижение и удаление рвут сессию сразу, повышение нет (старый
   * токен доживает со старыми правами). Так владелец не теряет сессию на шаге
   * назначения SUPER_ADMIN (план, раздел 6).
   *
   */
  private async checkStaffSession(
    userId: string,
    tokenPermissions: readonly string[],
  ): Promise<
    { ok: true; mustChangePassword: boolean } | { ok: false; reason: 'deleted' | 'role_changed' }
  > {
    const state = await this.auth.getSessionState(userId);
    if (!state || state.deleted) return { ok: false, reason: 'deleted' };
    const current = new Set<string>(permissionsForRole(this.rolePermissions, state.role));
    if (!tokenPermissions.every((permission) => current.has(permission))) {
      return { ok: false, reason: 'role_changed' };
    }
    return { ok: true, mustChangePassword: state.mustChangePassword };
  }
}

function extractBearer(request: Request): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !value) return null;
  return value;
}
