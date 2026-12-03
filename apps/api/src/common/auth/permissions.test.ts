import { describe, expect, it } from 'vitest';
import { UserRole } from '../../generated/prisma/enums';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  hasPermission,
  permissionsForRole,
} from './permissions';

describe('таблица «роль, права»', () => {
  it('ADMIN получает весь перечень: новое право у супер-админа появляется само', () => {
    expect([...DEFAULT_ROLE_PERMISSIONS.ADMIN].sort()).toEqual([...PERMISSIONS].sort());
    // Ссылка на перечень, а не копия списка: дописанное в PERMISSIONS право
    // не потеряется у админа из-за забытой строки таблицы.
    expect(DEFAULT_ROLE_PERMISSIONS.ADMIN).toBe(ALL_PERMISSIONS);
  });

  it('перечень прав совпадает с контрактом §3.1: 18 прав', () => {
    expect(PERMISSIONS).toHaveLength(18);
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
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
    expect(permissionsForRole(DEFAULT_ROLE_PERMISSIONS, 'ADMIN')).toBe(ALL_PERMISSIONS);
  });

  it('новая роль добавляется строкой таблицы', () => {
    const map = { ...DEFAULT_ROLE_PERMISSIONS, TEST_ROLE: ['admin.access'] as const };
    const actor = { permissions: permissionsForRole(map, 'TEST_ROLE') };
    expect(hasPermission(actor, 'admin.access')).toBe(true);
    expect(hasPermission(actor, 'requests.delete')).toBe(false);
  });
});
