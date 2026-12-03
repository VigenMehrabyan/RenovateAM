import type { AdminActionTarget, AdminActionType, UserRole } from '@db/enums';

/** DI-токен публичного сервиса модуля audit. */
export const AUDIT_PUBLIC_SERVICE = 'AUDIT_PUBLIC_SERVICE';

/** Значение поля details: только статусы, числа, коды и текст решения клиента. */
export type AuditDetails = Record<string, unknown>;

/**
 * Запись журнала действий администратора.
 *
 * Контактов клиента (имя, телефон, почта, адрес, текст переписки) здесь
 * быть не должно: удаление может быть выполнением просьбы стереть
 * персональные данные (решение заказчика 7а.7, К-П4.11).
 */
export interface AuditEntry {
  /** null, если действие не связано с учётной записью. */
  actorId: string | null;
  /** Роль на момент действия. */
  actorRole: UserRole;
  action: AdminActionType;
  targetType: AdminActionTarget;
  targetId: string;
  targetNumber?: number | null;
  /** Одна массовая операция: общий идентификатор всех её строк. */
  operationId: string;
  /** Сколько записей было в выборе операции. */
  operationSize: number;
  details?: AuditDetails;
}

export interface AuditPublicService {
  /**
   * Пишет строку журнала. Вызывается ПОСЛЕ коммита действия: транзакций
   * через модули в проекте нет (docs/ARCHITECTURE.md §2.1).
   *
   * Никогда не бросает: сбой записи не должен превращать выполненное
   * необратимое действие в ошибку для администратора. Сбой уходит в лог
   * строкой `event=admin_audit_write_failed` со всеми полями записи.
   */
  record(entry: AuditEntry): Promise<void>;
}
