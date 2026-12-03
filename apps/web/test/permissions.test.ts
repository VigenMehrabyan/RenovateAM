import { describe, expect, it } from 'vitest';
import { can, isStaff } from '@/features/auth/auth-context';
import { ALL_PERMISSIONS, ROLE_PERMISSIONS, SUPER_ADMIN_ONLY, makeUser } from './render';

/**
 * Права на сайте (план 2026-12-admin-archive-delete, К-П5.4; план
 * 2026-12-admin-users, Р-1): решение «показывать или нет» принимается по
 * списку прав из `/auth/me`, роль на него не влияет.
 */
describe('can()', () => {
  it('владелец получает все 24 права, ADMIN 16: без ставок и раздела «Сотрудники»', () => {
    expect(ALL_PERMISSIONS).toHaveLength(24);
    expect(ROLE_PERMISSIONS.SUPER_ADMIN).toHaveLength(24);
    expect(ROLE_PERMISSIONS.ADMIN).toHaveLength(16);
    const owner = makeUser({ role: 'SUPER_ADMIN' });
    const admin = makeUser({ role: 'ADMIN' });
    for (const permission of SUPER_ADMIN_ONLY) {
      expect(can(owner, permission), permission).toBe(true);
      expect(can(admin, permission), permission).toBe(false);
    }
  });

  it('сметчик без архива, удаления и любого статуса; у ADMIN они есть', () => {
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
    expect(can(makeUser({ role: 'SUPER_ADMIN', permissions: [] }), 'staff.read')).toBe(false);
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
    const { permissions: _drop, ...legacy } = makeUser({ role: 'SUPER_ADMIN' });
    expect(can(legacy, 'admin.access')).toBe(false);
    expect(can(null, 'admin.access')).toBe(false);
  });
});
