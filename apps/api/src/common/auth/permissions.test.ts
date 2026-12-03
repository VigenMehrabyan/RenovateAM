import { describe, expect, it } from 'vitest';
import { UserRole } from '../../generated/prisma/enums';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  SUPER_ADMIN_ONLY,
  hasPermission,
  permissionsForRole,
} from './permissions';

describe('таблица «роль, права»', () => {
  it('SUPER_ADMIN получает весь перечень по ссылке: новое право у владельца появляется само (К-З.3)', () => {
    expect([...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN].sort()).toEqual([...PERMISSIONS].sort());
    // Ссылка на перечень, а не копия списка: дописанное в PERMISSIONS право
    // не потеряется у владельца из-за забытой строки таблицы.
    expect(DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN).toBe(ALL_PERMISSIONS);
    expect(DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN).toHaveLength(24);
  });

  it('перечень прав совпадает с контрактом §3.1: 24 права', () => {
    expect(PERMISSIONS).toHaveLength(24);
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });

  it('ADMIN получает ровно 16 прав: всё, кроме ставок и сотрудников (К-З.1)', () => {
    // Точный список, а не «перечень минус»: новое право делает тест красным,
    // пока разработчик не решит, у кого оно.
    expect([...DEFAULT_ROLE_PERMISSIONS.ADMIN].sort()).toEqual(
      [
        'admin.access',
        'requests.read_all',
        'requests.status.change',
        'requests.status.change_any',
        'requests.comment',
        'quotes.upload',
        'quotes.download',
        'requests.archive.view',
        'requests.archive',
        'requests.restore',
        'requests.delete',
        'chat.leads.read',
        'chat.leads.handle',
        'chat.leads.delete',
        'users.read',
        'files.download_any',
      ].sort(),
    );
  });

  it('только у владельца 8 прав: ставки и шесть прав раздела «Сотрудники» (К-З.2)', () => {
    expect([...SUPER_ADMIN_ONLY].sort()).toEqual(
      [
        'pricing.rates.read',
        'pricing.rates.write',
        'staff.read',
        'staff.create',
        'staff.update',
        'staff.password.reset',
        'staff.role.change',
        'staff.delete',
      ].sort(),
    );
    for (const permission of SUPER_ADMIN_ONLY) {
      expect(DEFAULT_ROLE_PERMISSIONS.ADMIN, permission).not.toContain(permission);
      expect(DEFAULT_ROLE_PERMISSIONS.ESTIMATOR, permission).not.toContain(permission);
      expect(DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN, permission).toContain(permission);
    }
  });

  it('ESTIMATOR получает ровно то, что имел: без архива, удаления и «любого статуса»', () => {
    expect([...DEFAULT_ROLE_PERMISSIONS.ESTIMATOR].sort()).toEqual(
      [
        'admin.access',
        'requests.read_all',
        'requests.status.change',
        'requests.comment',
        'quotes.upload',
        'quotes.download',
        'chat.leads.read',
        'chat.leads.handle',
        'files.download_any',
      ].sort(),
    );
  });

  it('CLIENT прав не имеет: своё держится на владении', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.CLIENT).toEqual([]);
  });

  it('у каждой роли из enum есть строка таблицы', () => {
    for (const role of Object.values(UserRole)) {
      expect(DEFAULT_ROLE_PERMISSIONS).toHaveProperty(role);
    }
  });

  it('неизвестная роль получает пустой набор, а не чужие права', () => {
    expect(permissionsForRole(DEFAULT_ROLE_PERMISSIONS, 'TEST_ROLE')).toEqual([]);
    expect(permissionsForRole(DEFAULT_ROLE_PERMISSIONS, 'toString')).toEqual([]);
    expect(permissionsForRole(DEFAULT_ROLE_PERMISSIONS, 'SUPER_ADMIN')).toBe(ALL_PERMISSIONS);
  });

  it('новая роль добавляется строкой таблицы', () => {
    const map = { ...DEFAULT_ROLE_PERMISSIONS, TEST_ROLE: ['admin.access'] as const };
    const actor = { permissions: permissionsForRole(map, 'TEST_ROLE') };
    expect(hasPermission(actor, 'admin.access')).toBe(true);
    expect(hasPermission(actor, 'requests.delete')).toBe(false);
  });
});
