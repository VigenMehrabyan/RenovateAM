import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '@modules/audit/audit.module';
import { PricingModule } from '@modules/pricing/pricing.module';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { AUTH_PUBLIC_SERVICE } from './public';
import { ASSIGNABLE_ROLES, ASSIGNABLE_STAFF_ROLES } from './staff/staff-roles';
import { StaffController } from './staff/staff.controller';
import { StaffRepository } from './staff/staff.repository';
import { StaffService } from './staff/staff.service';

/**
 * Модуль аутентификации.
 *
 * Наружу экспортируется только AUTH_PUBLIC_SERVICE. AuthRepository и
 * AuthService-как-класс остаются приватными: чужой модуль не может
 * заинжектить их — DI не найдёт провайдер.
 *
 * Раздел «Сотрудники» (`/admin/staff`, подпапка staff/) живёт здесь же:
 * таблица users принадлежит auth (план админов, Р-2). Журнал действий он
 * пишет через публичный сервис audit, листового модуля без зависимостей.
 */
@Module({
  imports: [JwtModule.register({}), PricingModule, AuditModule],
  controllers: [AuthController, StaffController],
  providers: [
    AuthService,
    AuthRepository,
    StaffService,
    StaffRepository,
    { provide: ASSIGNABLE_ROLES, useValue: ASSIGNABLE_STAFF_ROLES },
    { provide: AUTH_PUBLIC_SERVICE, useExisting: AuthService },
  ],
  exports: [AUTH_PUBLIC_SERVICE],
})
export class AuthModule {}
