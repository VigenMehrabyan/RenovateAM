import { IsString, Length, Matches, MaxLength } from 'class-validator';
import { PASSWORD_RULE } from '../credential-rules';

/**
 * Смена своего пароля вошедшим пользователем (план, Р-4). Текущий пароль
 * обязателен и при обязательной смене: сменить пароль может только тот, кто
 * его знает, а не тот, кто сел за оставленную открытой вкладку.
 */
export class ChangePasswordDto {
  @IsString({ message: 'currentPassword must be a string' })
  @Length(1, 200, { message: 'currentPassword must be 1-200 characters' })
  currentPassword!: string;

  @IsString({ message: 'newPassword must be a string' })
  @MaxLength(200, { message: 'newPassword must be at most 200 characters' })
  @Matches(PASSWORD_RULE, {
    message: 'newPassword must be at least 8 characters and contain a letter and a digit',
  })
  newPassword!: string;
}
