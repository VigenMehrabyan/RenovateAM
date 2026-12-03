import { AppException } from '../errors/app.exception';
import { ErrorCode, type ApiErrorDetail } from '../errors/error-codes';

/**
 * Массовые операции админки: один формат выбора и один отчёт на заявки и
 * лиды чата (docs/requirements/2026-12-admin-archive-delete-plan.md, Р-7, §3.3).
 */

/** Не больше 100 идентификаторов в одном вызове: как максимальный pageSize. */
export const BULK_MAX_IDS = 100;

/**
 * Не больше 500 записей в режиме «все по фильтру». Предел защищает от
 * таймаута при чистке хранилища (до 10 файлов и нескольких смет на заявку).
 */
export const BULK_MAX_BY_FILTER = 500;

export type BulkAction = 'ARCHIVE' | 'RESTORE' | 'DELETE';
export type BulkItemResult = 'DONE' | 'SKIPPED' | 'FAILED';
export type BulkItemCode =
  /** SKIPPED: архивация архивной. */
  | 'ALREADY_ARCHIVED'
  /** SKIPPED: возврат активной. */
  | 'NOT_ARCHIVED'
  /** SKIPPED: записи нет (уже удалена, не лид). */
  | 'NOT_FOUND'
  /** FAILED: сбой на этой записи, остальные выполнены. */
  | 'INTERNAL_ERROR';

export interface BulkReportItem {
  id: string;
  /** Номер заявки; null у лидов чата и у не найденных. */
  number: number | null;
  result: BulkItemResult;
  /** null при DONE. */
  code: BulkItemCode | null;
  /** Только удаление заявок: объекты хранилища, которые не стёрлись. */
  filesNotDeleted: number;
}

export interface BulkReport {
  action: BulkAction;
  done: number;
  skipped: number;
  failed: number;
  items: BulkReportItem[];
}

export function buildReport(action: BulkAction, items: BulkReportItem[]): BulkReport {
  return {
    action,
    done: items.filter((item) => item.result === 'DONE').length,
    skipped: items.filter((item) => item.result === 'SKIPPED').length,
    failed: items.filter((item) => item.result === 'FAILED').length,
    items,
  };
}

/** Разобранный выбор: список идентификаторов либо фильтр вкладки. */
export type ParsedSelection<F> =
  { kind: 'ids'; ids: string[] } | { kind: 'filter'; filter: F; expectedTotal: number | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Разбор тела массовой операции или предпросмотра.
 *
 * Ровно одно из двух: `ids` (1-100 UUID без повторов) или `filter` (+
 * `expectedTotal` у операции). Все ошибки собираются разом и уходят одним
 * `422 VALIDATION_FAILED` с кодами из §3.3 контракта: сайт показывает текст
 * по коду, а не по сообщению. Ничего не выполняется, пока тело неверно.
 *
 * @param parseFilter разбирает `filter` своего списка и дописывает ошибки в details
 * @param requireExpectedTotal операция требует `expectedTotal`, предпросмотр нет
 */
export function parseBulkSelection<F>(
  body: { ids?: unknown; filter?: unknown; expectedTotal?: unknown },
  options: {
    parseFilter: (raw: unknown, details: ApiErrorDetail[]) => F | null;
    requireExpectedTotal: boolean;
  },
): ParsedSelection<F> {
  const details: ApiErrorDetail[] = [];
  const hasIds = body.ids !== undefined && body.ids !== null;
  const hasFilter = body.filter !== undefined && body.filter !== null;

  if (!hasIds && !hasFilter) {
    throw validationFailed([{ field: 'selection', code: 'REQUIRED' }]);
  }
  if (hasIds && hasFilter) {
    throw validationFailed([{ field: 'selection', code: 'AMBIGUOUS' }]);
  }

  if (hasIds) {
    const ids = parseIds(body.ids, details);
    if (details.length > 0 || !ids) throw validationFailed(details);
    return { kind: 'ids', ids };
  }

  const filter = options.parseFilter(body.filter, details);
  let expectedTotal: number | null = null;
  if (options.requireExpectedTotal) {
    if (body.expectedTotal === undefined || body.expectedTotal === null) {
      details.push({ field: 'expectedTotal', code: 'REQUIRED' });
    } else if (
      typeof body.expectedTotal !== 'number' ||
      !Number.isInteger(body.expectedTotal) ||
      body.expectedTotal < 1
    ) {
      details.push({ field: 'expectedTotal', code: 'INVALID' });
    } else {
      expectedTotal = body.expectedTotal;
    }
  }
  if (details.length > 0 || filter === null) throw validationFailed(details);
  return { kind: 'filter', filter, expectedTotal };
}

function parseIds(raw: unknown, details: ApiErrorDetail[]): string[] | null {
  if (!Array.isArray(raw)) {
    details.push({ field: 'ids', code: 'INVALID' });
    return null;
  }
  if (raw.length === 0) {
    details.push({ field: 'ids', code: 'EMPTY' });
    return null;
  }
  if (raw.length > BULK_MAX_IDS) {
    details.push({ field: 'ids', code: 'TOO_MANY' });
    return null;
  }
  if (raw.some((value) => typeof value !== 'string' || !UUID.test(value))) {
    details.push({ field: 'ids', code: 'INVALID' });
    return null;
  }
  const ids = (raw as string[]).map((value) => value.toLowerCase());
  if (new Set(ids).size !== ids.length) {
    details.push({ field: 'ids', code: 'DUPLICATE' });
    return null;
  }
  return ids;
}

/** Объект фильтра без лишних ключей: опечатка в имени не должна расширять выбор. */
export function readFilterObject(
  raw: unknown,
  allowed: readonly string[],
  details: ApiErrorDetail[],
): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    details.push({ field: 'filter', code: 'INVALID' });
    return null;
  }
  const object = raw as Record<string, unknown>;
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) details.push({ field: `filter.${key}`, code: 'INVALID' });
  }
  return object;
}

/**
 * Сверка области «все по фильтру» перед выполнением: сначала предел, затем
 * число, которое видел администратор. Ни одна из ошибок ничего не меняет.
 */
export function assertSelectionMatches(total: number, expectedTotal: number): void {
  if (total > BULK_MAX_BY_FILTER) {
    throw new AppException(
      422,
      ErrorCode.SELECTION_TOO_LARGE,
      `Selection has ${total} records, the limit is ${BULK_MAX_BY_FILTER}`,
      {
        details: [
          { field: 'total', code: 'TOO_LARGE', value: total },
          { field: 'limit', code: 'MAX', value: BULK_MAX_BY_FILTER },
        ],
      },
    );
  }
  if (total !== expectedTotal) {
    throw new AppException(
      409,
      ErrorCode.SELECTION_CHANGED,
      `Selection has ${total} records, expected ${expectedTotal}`,
      { details: [{ field: 'total', code: 'MISMATCH', value: total }] },
    );
  }
}

export function validationFailed(details: ApiErrorDetail[]): AppException {
  return new AppException(422, ErrorCode.VALIDATION_FAILED, 'Invalid bulk selection', {
    details,
  });
}

/**
 * Выполняет функцию над списком с ограниченной параллельностью и сохраняет
 * порядок результатов.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}
