import { IsOptional } from 'class-validator';
import { StaffEmail, StaffFullName, StaffPhone } from '../staff-fields';

/**
 * Правка сотрудника: имя, почта, телефон, минимум одно поле (проверяет
 * сервис, `details: [{ field: 'body', code: 'EMPTY' }]`). Роль, пароль, id и
 * любые другие поля отвергает ValidationPipe (`forbidNonWhitelisted`):
 * роль меняется только отдельным вызовом (К-Г.1, К-Д.7).
 */
export class UpdateStaffDto {
  @IsOptional()
  @StaffFullName()
  fullName?: string;

  @IsOptional()
  @StaffEmail()
  email?: string;

  @IsOptional()
  @StaffPhone()
  phone?: string;
}
