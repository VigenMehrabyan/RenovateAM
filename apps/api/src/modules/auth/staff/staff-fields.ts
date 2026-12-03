import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches, MaxLength } from 'class-validator';
import { ARMENIAN_PHONE } from '../credential-rules';

/**
 * Правила полей сотрудника: одни для создания и правки (К-А.6-К-А.8, К-Г.2).
 * Декораторы собраны здесь, чтобы два DTO не разошлись.
 */

/**
 * Имя: первая буква обязательна, дальше буквы латиницы, кириллицы и
 * армянского, пробел, дефис, апостроф и точка. Цифры и прочие знаки нет.
 */
export const STAFF_NAME =
  /^(?:(?=\p{L})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Armenian}])(?:(?=\p{L})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Armenian}]|[ .'-])*$/u;

/** Строка без пробелов по краям; не строку оставляет как есть, её отвергнет IsString. */
export const trimmed = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

/** Почта в нижнем регистре и без пробелов по краям: уникальность без учёта регистра. */
export const lowercased = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

/** Декораторы поля «имя». Сообщения начинаются с имени поля: фильтр берёт его в details. */
export function StaffFullName(): PropertyDecorator {
  return (target, key) => {
    trimmed()(target, key);
    IsString({ message: 'fullName must be a string' })(target, key);
    Length(2, 200, { message: 'fullName must be 2-200 characters' })(target, key);
    Matches(STAFF_NAME, { message: 'fullName contains characters that are not allowed' })(
      target,
      key,
    );
  };
}

export function StaffEmail(): PropertyDecorator {
  return (target, key) => {
    lowercased()(target, key);
    IsEmail({}, { message: 'email must be an email' })(target, key);
    MaxLength(320, { message: 'email must be at most 320 characters' })(target, key);
  };
}

export function StaffPhone(): PropertyDecorator {
  return (target, key) => {
    Matches(ARMENIAN_PHONE, { message: 'phone must match +374XXXXXXXX' })(target, key);
  };
}
