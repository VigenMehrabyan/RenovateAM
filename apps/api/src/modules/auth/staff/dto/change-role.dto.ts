import { IsString, MaxLength } from 'class-validator';

/** Смена роли. Допустимость роли проверяет сервис (`422 ROLE_NOT_ASSIGNABLE`). */
export class ChangeRoleDto {
  @IsString({ message: 'role must be a string' })
  @MaxLength(32, { message: 'role must be at most 32 characters' })
  role!: string;
}
