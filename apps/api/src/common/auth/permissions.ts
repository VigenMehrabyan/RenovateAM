import { UserRole } from '@db/enums';

/**
 * Права (docs/requirements/2026-12-admin-archive-delete-plan.md, Р-1 и §3.1).
 *
 * Код спрашивает не «кто ты», а «можно ли тебе X»: роль это лишь ключ в
 * таблице ниже. Новая роль (оценщик, account manager) добавляется строкой
 * таблицы, без правок контроллеров и сервисов.
 *
 * Права вычисляются на сервере по роли из access-токена на каждый запрос и в
 * токен не пишутся: правка таблицы не требует перевыпуска токенов (К-П5.5).
 */
export const PERMISSIONS = [
  /** Вход в админку. */
  'admin.access',
  /** Видеть любые заявки: очередь, карточку, файлы. */
  'requests.read_all',
  /** Менять статус по графу TRANSITIONS. */
  'requests.status.change',
  /** Любой статус из любого, включая ACCEPTED и REJECTED. */
  'requests.status.change_any',
  /** Писать в обсуждение любой заявки. */
  'requests.comment',
  'quotes.upload',
  'quotes.download',
  /** Видеть вкладку «Архив» и архивные заявки. Без него архивной заявки нет. */
  'requests.archive.view',
  'requests.archive',
  'requests.restore',
  /** Удалить заявку навсегда. */
  'requests.delete',
  'chat.leads.read',
  /** Отметка «обработан». */
  'chat.leads.handle',
  'chat.leads.delete',
  'pricing.rates.read',
  'pricing.rates.write',
  'users.read',
  /** Скачать любой файл заявки. */
  'files.download_any',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Полный перечень. Супер-админ получает ссылку на него, а не копию списка. */
export const ALL_PERMISSIONS: readonly Permission[] = PERMISSIONS;

/** Таблица «роль, права». Ключ строковый: в тесте добавляется фиктивная роль. */
export type RolePermissionMap = Readonly<Record<string, readonly Permission[]>>;

/** DI-токен таблицы «роль, права». Тест подменяет её через overrideProvider. */
export const ROLE_PERMISSIONS = 'ROLE_PERMISSIONS';

/**
 * Права трёх существующих ролей.
 *
 * ESTIMATOR получает ровно то, что имел до появления прав: архив, удаление и
 * «любой статус» только у ADMIN (решение заказчика 7а.9). CLIENT прав не
 * имеет: доступ к своему держится на владении заявкой, а не на праве.
 */
export const DEFAULT_ROLE_PERMISSIONS = {
  [UserRole.CLIENT]: [],
  [UserRole.ESTIMATOR]: [
    'admin.access',
    'requests.read_all',
    'requests.status.change',
    'requests.comment',
    'quotes.upload',
    'quotes.download',
    'chat.leads.read',
    'chat.leads.handle',
    'files.download_any',
  ],
  [UserRole.ADMIN]: ALL_PERMISSIONS,
} as const satisfies Record<UserRole, readonly Permission[]>;

/** Права роли. Неизвестная роль получает пустой набор: дефолт «закрыто». */
export function permissionsForRole(map: RolePermissionMap, role: string): readonly Permission[] {
  return Object.prototype.hasOwnProperty.call(map, role) ? (map[role] ?? []) : [];
}

/** Есть ли у актора право. */
export function hasPermission(
  actor: { readonly permissions: readonly Permission[] },
  permission: Permission,
): boolean {
  return actor.permissions.includes(permission);
}
