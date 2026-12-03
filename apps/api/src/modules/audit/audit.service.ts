import { Injectable, Logger } from '@nestjs/common';
import { AuditRepository } from './audit.repository';
import type { AuditEntry, AuditPublicService } from './public';

@Injectable()
export class AuditService implements AuditPublicService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly repository: AuditRepository) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.repository.create(entry);
    } catch (error) {
      // Действие уже выполнено и закоммичено. Строка лога несёт все поля
      // записи, чтобы журнал можно было восстановить вручную; контактов в
      // записи нет по контракту, текст ошибки базы нужен для разбора.
      this.logger.error(
        `event=admin_audit_write_failed entry=${JSON.stringify(entry)} error=${errorText(error)}`,
      );
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
