import { randomInt } from 'node:crypto';

/**
 * Временный пароль сотрудника (docs/requirements/2026-12-admin-users-plan.md, Р-3).
 *
 * Генерируется только на сервере и уходит единственным путём: письмом самому
 * сотруднику. В БД лежит bcrypt-хеш, в ответах API, логах и журнале действий
 * открытого пароля нет.
 */

/** Срок временного пароля: 72 часа с момента выдачи (решение заказчика 7а.4). */
export const TEMP_PASSWORD_TTL_MS = 72 * 60 * 60 * 1000;

/** Тот же срок в часах, для подписи в интерфейсе (`tempPasswordTtlHours`). */
export const TEMP_PASSWORD_TTL_HOURS = TEMP_PASSWORD_TTL_MS / (60 * 60 * 1000);

/** Длина пароля: 14 знаков из 57, около 81 бита. */
export const TEMP_PASSWORD_LENGTH = 14;

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';

/**
 * Алфавит без знаков, которые путают при переписывании с телефона: нет
 * `0 O 1 l I`. Только буквы и цифры: в HTML письма экранировать нечего, при
 * копировании нечего потерять.
 */
export const TEMP_PASSWORD_ALPHABET = UPPER + LOWER + DIGITS;

/**
 * Криптостойкий временный пароль. В нём всегда есть заглавная, строчная и
 * цифра, поэтому он проходит PASSWORD_RULE.
 *
 * Если какого-то класса нет, пароль генерируется заново целиком: подстановка
 * знака нужного класса в случайную позицию сместила бы распределение.
 * Вероятность повтора около 13 %, ожидаемое число попыток меньше 1.2.
 */
export function generateTemporaryPassword(): string {
  for (;;) {
    let password = '';
    for (let index = 0; index < TEMP_PASSWORD_LENGTH; index += 1) {
      password += TEMP_PASSWORD_ALPHABET[randomInt(TEMP_PASSWORD_ALPHABET.length)];
    }
    if (hasEveryClass(password)) return password;
  }
}

function hasEveryClass(password: string): boolean {
  return (
    [...password].some((char) => UPPER.includes(char)) &&
    [...password].some((char) => LOWER.includes(char)) &&
    [...password].some((char) => DIGITS.includes(char))
  );
}

/** Истёк ли временный пароль на момент `now`. Тот же ответ дают вход и список. */
export function isTempPasswordExpired(
  user: { mustChangePassword: boolean; tempPasswordExpiresAt: Date | null },
  now: Date,
): boolean {
  return (
    user.mustChangePassword &&
    user.tempPasswordExpiresAt !== null &&
    user.tempPasswordExpiresAt.getTime() < now.getTime()
  );
}

/** Статус пароля для раздела «Сотрудники», по часам сервера. */
export type PasswordState = 'ACTIVE' | 'PENDING' | 'EXPIRED';

export function passwordStateOf(
  user: { mustChangePassword: boolean; tempPasswordExpiresAt: Date | null },
  now: Date,
): PasswordState {
  if (!user.mustChangePassword) return 'ACTIVE';
  return isTempPasswordExpired(user, now) ? 'EXPIRED' : 'PENDING';
}
