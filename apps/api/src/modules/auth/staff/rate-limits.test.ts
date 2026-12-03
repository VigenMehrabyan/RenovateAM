import { describe, expect, it } from 'vitest';
import { AuthController } from '../auth.controller';
import { StaffController } from './staff.controller';

/**
 * Лимиты частоты (К-А.15, К-Б.8). В тестах троттлинг выключен
 * (AppThrottlerGuard), поэтому проверяются метаданные @Throttle на методах:
 * снять декоратор или поменять число значит покраснеть здесь.
 */
function limitOf(handler: unknown): { limit: unknown; ttl: unknown } {
  return {
    limit: Reflect.getMetadata('THROTTLER:LIMITdefault', handler as object),
    ttl: Reflect.getMetadata('THROTTLER:TTLdefault', handler as object),
  };
}

describe('лимиты частоты раздела «Сотрудники» и смены пароля', () => {
  it('создание сотрудника: 10 в минуту', () => {
    expect(limitOf(StaffController.prototype.create)).toEqual({ limit: 10, ttl: 60_000 });
  });

  it('новый временный пароль: 10 в минуту', () => {
    expect(limitOf(StaffController.prototype.resetPassword)).toEqual({ limit: 10, ttl: 60_000 });
  });

  it('смена своего пароля: 5 в минуту', () => {
    expect(limitOf(AuthController.prototype.changePassword)).toEqual({ limit: 5, ttl: 60_000 });
  });

  it('прочие эндпоинты раздела в общем лимите: своего @Throttle нет', () => {
    for (const handler of [
      StaffController.prototype.list,
      StaffController.prototype.detail,
      StaffController.prototype.update,
      StaffController.prototype.changeRole,
      StaffController.prototype.remove,
    ]) {
      expect(limitOf(handler).limit).toBeUndefined();
    }
  });
});
