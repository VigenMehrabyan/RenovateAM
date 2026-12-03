import { Global, Module } from '@nestjs/common';
import { DEFAULT_ROLE_PERMISSIONS, ROLE_PERMISSIONS } from './permissions';

/**
 * Таблица «роль, права» как провайдер.
 *
 * Глобальный модуль, а не провайдер корневого модуля: таблицу читают и
 * глобальный guard, и контроллер auth (права в ответе входа). Тест с
 * фиктивной ролью подменяет её одной строкой `overrideProvider`.
 */
@Global()
@Module({
  providers: [{ provide: ROLE_PERMISSIONS, useValue: DEFAULT_ROLE_PERMISSIONS }],
  exports: [ROLE_PERMISSIONS],
})
export class PermissionsModule {}
