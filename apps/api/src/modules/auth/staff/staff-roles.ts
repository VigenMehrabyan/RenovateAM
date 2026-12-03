import { UserRole } from '@db/enums';

/**
 * Роли, которые владелец назначает в разделе «Сотрудники» (решение заказчика
 * 7а.3): сейчас только «Администратор». Расширяется строкой, например
 * `[UserRole.ADMIN, UserRole.ESTIMATOR]`; сайт берёт список из ответа API
 * (`assignableRoles`) и сам ничего не решает.
 *
 * Здесь никогда не будет `SUPER_ADMIN` (повышение до владельца только SQL,
 * К-Д.4) и `CLIENT` (человек без прав удаляется, К-Д.3).
 */
export const ASSIGNABLE_STAFF_ROLES: readonly UserRole[] = [UserRole.ADMIN];

/** DI-токен списка: тест К-Д.2 подменяет его, не трогая код раздела. */
export const ASSIGNABLE_ROLES = 'ASSIGNABLE_STAFF_ROLES';

/** Роли сотрудников: всё, кроме клиента. */
export function isStaffAccountRole(role: UserRole): boolean {
  return role !== UserRole.CLIENT;
}
