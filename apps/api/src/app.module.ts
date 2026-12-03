import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { PermissionsModule } from '@common/auth/permissions.module';
import { AllExceptionsFilter } from '@common/errors/all-exceptions.filter';
import { AppThrottlerGuard } from '@common/guards/app-throttler.guard';
import { JwtAuthGuard } from '@common/guards/jwt-auth.guard';
import { PasswordChangeGuard } from '@common/guards/password-change.guard';
import { PermissionsGuard } from '@common/guards/permissions.guard';
import { THROTTLER_GROUPS } from '@common/guards/throttler-groups';
import { PrismaModule } from '@common/prisma/prisma.module';
import { AppConfigModule } from './config/config.module';
import { AdminModule } from '@modules/admin/admin.module';
import { AuditModule } from '@modules/audit/audit.module';
import { AuthModule } from '@modules/auth/auth.module';
import { ChatModule } from '@modules/chat/chat.module';
import { FilesModule } from '@modules/files/files.module';
import { NotificationsModule } from '@modules/notifications/notifications.module';
import { PricingModule } from '@modules/pricing/pricing.module';
import { RequestsModule } from '@modules/requests/requests.module';

/**
 * Корневой модуль.
 *
 * JwtAuthGuard включён глобально: дефолт — «закрыто», публичные эндпоинты
 * помечаются @Public(). Забытый декоратор делает эндпоинт недоступным,
 * а не открытым.
 *
 * PasswordChangeGuard идёт следом: пока пароль временный, закрыто всё
 * непубличное, кроме GET /auth/me и POST /auth/change-password
 * (docs/requirements/2026-12-admin-users-plan.md, Р-4).
 *
 * PermissionsGuard последний: проверяет @RequirePermissions по правам,
 * которые JwtAuthGuard вычислил из роли токена (docs/ARCHITECTURE.md §6.3).
 * Порядок регистрации APP_GUARD и есть порядок проверки.
 */
@Module({
  imports: [
    AppConfigModule,
    // Две группы лимитов, каждая со своим предикатом «мой ли это запрос»
    // (см. @common/guards/throttler-groups): иначе лимит чата применился бы
    // ко всему API, а не только к виджету.
    ThrottlerModule.forRoot(THROTTLER_GROUPS),
    JwtModule.register({}),
    PrismaModule,
    PermissionsModule,
    NotificationsModule,
    AuditModule,
    PricingModule,
    AuthModule,
    FilesModule,
    RequestsModule,
    AdminModule,
    ChatModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PasswordChangeGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
