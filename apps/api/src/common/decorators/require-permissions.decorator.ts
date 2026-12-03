import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../auth/permissions';

export const PERMISSIONS_KEY = 'requiredPermissions';

/**
 * Закрывает эндпоинт правами. Проверяет глобальный PermissionsGuard.
 *
 * Метаданные класса и метода объединяются: на классе `admin.access`, на
 * методе конкретное действие, нужен каждый из перечисленных.
 */
export const RequirePermissions = (
  ...permissions: Permission[]
): MethodDecorator & ClassDecorator => SetMetadata(PERMISSIONS_KEY, permissions);
