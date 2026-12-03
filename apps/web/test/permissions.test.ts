import { describe, expect, it } from 'vitest';
import { can, isStaff } from '@/features/auth/auth-context';
import { ALL_PERMISSIONS, ROLE_PERMISSIONS, makeUser } from './render';

/**
 * Права на сайте (план 2026-12-admin-archive-delete, К-П5.4): решение
 * «показывать или нет» принимается по списку прав из `/auth/me`, роль на
 * него не влияет. Каркас под будущую матрицу ролей.
 */
describe('can()', () => {
  it('ADMIN по контракту получает все 18 прав, сметчик без архива, удаления и любого статуса', () => {
    expect(ALL_PERMISSIONS).toHaveLength(18);
    const estimator = makeUser({ role: 'ESTIMATOR' });
    for (const permission of [
      'requests.archive.view',
      'requests.archive',
      'requests.restore',
      'requests.delete',
      'requests.status.change_any',
      'chat.leads.delete',
    ] as const) {
      expect(can(estimator, permission)).toBe(false);
      expect(can(makeUser({ role: 'ADMIN' }), permission)).toBe(true);
    }
  });

  it('решает список прав, а не роль', () => {
    expect(can(makeUser({ role: 'ADMIN', permissions: [] }), 'requests.delete')).toBe(false);
    expect(
      can(makeUser({ role: 'CLIENT', permissions: ['requests.delete'] }), 'requests.delete'),
    ).toBe(true);
    expect(isStaff(makeUser({ role: 'ADMIN', permissions: [] }))).toBe(false);
    expect(isStaff(makeUser({ role: 'CLIENT', permissions: ROLE_PERMISSIONS.ESTIMATOR }))).toBe(
      true,
    );
  });

  it('ответ сервера без поля прав: прав нет', () => {
    const { permissions: _drop, ...legacy } = makeUser({ role: 'ADMIN' });
    expect(can(legacy, 'admin.access')).toBe(false);
    expect(can(null, 'admin.access')).toBe(false);
  });
});
