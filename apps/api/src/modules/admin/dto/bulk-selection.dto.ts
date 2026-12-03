import { Allow } from 'class-validator';
import { parseBulkSelection, readFilterObject, type ParsedSelection } from '@common/bulk/bulk';
import type { ApiErrorDetail } from '@common/errors/error-codes';
import { RequestStatus } from '@db/enums';

/**
 * Тело массовой операции над заявками и её предпросмотра (план §3.3).
 *
 * Поля объявлены без правил class-validator: форма выбора (либо `ids`, либо
 * `filter`) не ложится на декораторы, а сайту нужны точные коды ошибок из
 * контракта. Разбор и коды делает parseRequestsSelection.
 */
export class BulkSelectionDto {
  @Allow()
  ids?: unknown;

  @Allow()
  filter?: unknown;

  @Allow()
  expectedTotal?: unknown;
}

/** Фильтр вкладки в теле: телефон admin потом переводит в пользователей. */
export interface RequestsBulkFilter {
  archived: boolean;
  status?: RequestStatus;
  phone?: string;
}

const PHONE = /^\+374\d{8}$/;
const STATUSES = Object.values(RequestStatus) as string[];

/**
 * Разбор выбора заявок.
 *
 * @param purpose операция или предпросмотр. Архивировать можно только со
 *   вкладки «Активные», возвращать только из «Архива» (иначе
 *   `filter.archived INVALID`); удаление и предпросмотр принимают обе.
 */
export function parseRequestsSelection(
  dto: BulkSelectionDto,
  purpose: 'ARCHIVE' | 'RESTORE' | 'DELETE' | 'PREVIEW',
): ParsedSelection<RequestsBulkFilter> {
  return parseBulkSelection(dto, {
    requireExpectedTotal: purpose !== 'PREVIEW',
    parseFilter: (raw, details) => parseFilter(raw, purpose, details),
  });
}

function parseFilter(
  raw: unknown,
  purpose: 'ARCHIVE' | 'RESTORE' | 'DELETE' | 'PREVIEW',
  details: ApiErrorDetail[],
): RequestsBulkFilter | null {
  const object = readFilterObject(raw, ['archived', 'status', 'phone'], details);
  if (!object) return null;

  let archived: boolean | null = null;
  if (object.archived === undefined || object.archived === null) {
    details.push({ field: 'filter.archived', code: 'REQUIRED' });
  } else if (typeof object.archived !== 'boolean') {
    details.push({ field: 'filter.archived', code: 'INVALID' });
  } else if (
    (purpose === 'ARCHIVE' && object.archived) ||
    (purpose === 'RESTORE' && !object.archived)
  ) {
    details.push({ field: 'filter.archived', code: 'INVALID' });
  } else {
    archived = object.archived;
  }

  const status = object.status;
  if (status !== undefined && (typeof status !== 'string' || !STATUSES.includes(status))) {
    details.push({ field: 'filter.status', code: 'INVALID' });
  }
  const phone = object.phone;
  if (phone !== undefined && (typeof phone !== 'string' || !PHONE.test(phone))) {
    details.push({ field: 'filter.phone', code: 'INVALID' });
  }

  if (archived === null || details.length > 0) return null;
  return {
    archived,
    ...(typeof status === 'string' ? { status: status as RequestStatus } : {}),
    ...(typeof phone === 'string' ? { phone } : {}),
  };
}
