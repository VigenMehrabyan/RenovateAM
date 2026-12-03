import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { Locale } from '@db/enums';
import { ARMENIAN_PHONE, PASSWORD_RULE } from '../credential-rules';

// Правила живут в credential-rules.ts: их же берут смена пароля и раздел
// «Сотрудники». Реэкспорт оставлен для прежних импортов.
export { ARMENIAN_PHONE, PASSWORD_RULE };

export class RegisterDto {
  @IsString()
  @Length(2, 200)
  fullName!: string;

  @IsEmail()
  @MaxLength(320)
  email!: string;

  @Matches(ARMENIAN_PHONE, { message: 'phone must match +374XXXXXXXX' })
  phone!: string;

  @IsString()
  @Length(5, 500)
  address!: string;

  @Matches(PASSWORD_RULE, {
    message: 'password must be at least 8 characters and contain a letter and a digit',
  })
  password!: string;

  @IsOptional()
  @IsEnum(Locale)
  locale?: Locale;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  quickEstimateIds?: string[];
}
