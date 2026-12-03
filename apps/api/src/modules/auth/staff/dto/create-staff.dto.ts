import { IsString, MaxLength } from 'class-validator';
import { StaffEmail, StaffFullName, StaffPhone } from '../staff-fields';

/**
 * Создание сотрудника (контракт §3.3). Пароля в теле нет: его генерирует
 * сервер. Роль обязательна и проверяется сервисом по ASSIGNABLE_STAFF_ROLES
 * (`422 ROLE_NOT_ASSIGNABLE`), здесь только «это строка».
 */
export class CreateStaffDto {
  @StaffFullName()
  fullName!: string;

  @StaffEmail()
  email!: string;

  @StaffPhone()
  phone!: string;

  @IsString({ message: 'role must be a string' })
  @MaxLength(32, { message: 'role must be at most 32 characters' })
  role!: string;
}
