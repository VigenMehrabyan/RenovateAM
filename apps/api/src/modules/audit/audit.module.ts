import { Module } from '@nestjs/common';
import { AuditRepository } from './audit.repository';
import { AuditService } from './audit.service';
import { AUDIT_PUBLIC_SERVICE } from './public';

/**
 * Журнал действий администратора (docs/ARCHITECTURE.md §2.2).
 *
 * Листовой модуль без зависимостей: в журнал пишут requests (архив,
 * возврат, удаление, ручной статус) и chat (удаление лидов). В модуле admin
 * журнал дал бы цикл: admin сам зависит от requests.
 */
@Module({
  providers: [
    AuditService,
    AuditRepository,
    { provide: AUDIT_PUBLIC_SERVICE, useExisting: AuditService },
  ],
  exports: [AUDIT_PUBLIC_SERVICE],
})
export class AuditModule {}
