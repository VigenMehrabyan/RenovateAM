import { describe, expect, it } from 'vitest';
import { PASSWORD_RULE } from '../dto/register.dto';
import {
  TEMP_PASSWORD_ALPHABET,
  TEMP_PASSWORD_LENGTH,
  TEMP_PASSWORD_TTL_HOURS,
  TEMP_PASSWORD_TTL_MS,
  generateTemporaryPassword,
  isTempPasswordExpired,
  passwordStateOf,
} from './temp-password';

describe('временный пароль (К-Б.1)', () => {
  it('1000 паролей: длина 14, PASSWORD_RULE, все три класса, без 0 O 1 l I, без повторов', () => {
    const seen = new Set<string>();
    for (let index = 0; index < 1000; index += 1) {
      const password = generateTemporaryPassword();
      expect(password).toHaveLength(TEMP_PASSWORD_LENGTH);
      expect(password).toMatch(PASSWORD_RULE);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).not.toMatch(/[0O1lI]/);
      expect([...password].every((char) => TEMP_PASSWORD_ALPHABET.includes(char))).toBe(true);
      seen.add(password);
    }
    expect(seen.size).toBe(1000);
  });

  it('алфавит: 57 знаков, только латиница и цифры, без неоднозначных', () => {
    expect(TEMP_PASSWORD_ALPHABET).toHaveLength(57);
    expect(new Set(TEMP_PASSWORD_ALPHABET).size).toBe(57);
    expect(TEMP_PASSWORD_ALPHABET).toMatch(/^[A-Za-z2-9]+$/);
    for (const ambiguous of ['0', 'O', '1', 'l', 'I']) {
      expect(TEMP_PASSWORD_ALPHABET).not.toContain(ambiguous);
    }
  });

  it('срок 72 часа', () => {
    expect(TEMP_PASSWORD_TTL_MS).toBe(72 * 60 * 60 * 1000);
    expect(TEMP_PASSWORD_TTL_HOURS).toBe(72);
  });

  it('статус пароля по часам сервера: PENDING до срока, EXPIRED после, ACTIVE без флага', () => {
    const expiresAt = new Date('2026-12-06T12:00:00Z');
    const temp = { mustChangePassword: true, tempPasswordExpiresAt: expiresAt };
    expect(passwordStateOf(temp, new Date('2026-12-06T11:59:59Z'))).toBe('PENDING');
    expect(passwordStateOf(temp, expiresAt)).toBe('PENDING');
    expect(passwordStateOf(temp, new Date('2026-12-06T12:00:00.001Z'))).toBe('EXPIRED');
    expect(isTempPasswordExpired(temp, new Date('2026-12-06T12:00:00.001Z'))).toBe(true);
    expect(
      passwordStateOf({ mustChangePassword: false, tempPasswordExpiresAt: null }, new Date()),
    ).toBe('ACTIVE');
  });
});
