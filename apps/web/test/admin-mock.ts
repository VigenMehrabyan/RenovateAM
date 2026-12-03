/**
 * Мок API админки по контракту плана 2026-12-admin-archive-delete (§3).
 *
 * Не второй контракт, а его прямое прочтение: очередь с вкладками и
 * `counts`, предпросмотр, четыре массовые операции с отчётом по каждой
 * записи, `SELECTION_CHANGED` и `SELECTION_TOO_LARGE`. Когда backend готов,
 * ответы сверяются с живым API (план §4.3) и фикстуры правятся здесь.
 */
import { vi } from 'vitest';
import type {
  AdminQueueItem,
  BulkReport,
  BulkReportItem,
  RequestResponse,
  RequestStatus,
} from '@/lib/api-types';

export interface MockRequest extends AdminQueueItem {
  hasQuote: boolean;
  hasDecision: boolean;
}

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

const OPEN: readonly RequestStatus[] = ['NEW', 'IN_PROGRESS', 'NEEDS_INFO', 'QUOTE_READY'];

export function makeRequest(index: number, overrides: Partial<MockRequest> = {}): MockRequest {
  const number = 100 + index;
  return {
    id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    number,
    status: 'NEW',
    needsManual: false,
    // Чем больше номер, тем позже создана: сортировка «сначала новые».
    createdAt: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString(),
    client: {
      id: `c${number}`,
      fullName: `Клиент ${number}`,
      email: `c${number}@example.am`,
      phone: `+3749100${String(number).padStart(4, '0')}`,
      address: 'Ереван',
    },
    estimateSummary: { amountMin: 4_000_000, amountMax: 5_000_000 },
    filesCount: 1,
    duplicatePhoneCount: 1,
    archivedAt: null,
    archivedBy: null,
    hasQuote: false,
    hasDecision: false,
    ...overrides,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function apiError(
  status: number,
  code: string,
  details?: Array<{ field: string; code: string; value?: number }>,
): Response {
  return json(status, {
    error: { code, message: code, ...(details ? { details } : {}), requestId: 'mock' },
  });
}

export interface AdminMock {
  requests: MockRequest[];
  calls: Call[];
  /** Подмена ответа операции: вернуть Response, чтобы ответить по-своему. */
  override: ((call: Call) => Response | Promise<Response> | null) | null;
  bulkCalls: (action?: string) => Call[];
}

function card(item: MockRequest): RequestResponse {
  return {
    id: item.id,
    number: item.number,
    status: item.status,
    address: 'Ереван, Маштоца 10',
    needsManual: false,
    comment: null,
    createdAt: item.createdAt,
    updatedAt: item.createdAt,
    estimate: null,
    files: [],
    quote: item.hasQuote ? { id: 'q', totalAmount: 5_000_000, createdAt: item.createdAt } : null,
    decision: item.hasDecision
      ? { result: 'ACCEPTED', reason: null, comment: null, createdAt: item.createdAt }
      : null,
    statusLog: [],
    comments: [],
    client: item.client,
    archivedAt: item.archivedAt,
    archivedBy: item.archivedBy,
  };
}

/** Ставит мок на `fetch`. Возвращает его состояние для проверок. */
export function installAdminMock(requests: MockRequest[]): AdminMock {
  const mock: AdminMock = {
    requests,
    calls: [],
    override: null,
    bulkCalls: (action) =>
      mock.calls.filter(
        (call) =>
          call.method === 'POST' &&
          call.path.startsWith('/admin/requests/bulk/') &&
          !call.path.endsWith('/preview') &&
          (action === undefined || call.path.endsWith(`/${action}`)),
      ),
  };

  const scope = (filter: { archived?: boolean; status?: string; phone?: string }): MockRequest[] =>
    mock.requests
      .filter((item) => (item.archivedAt !== null) === Boolean(filter.archived))
      .filter((item) => !filter.status || item.status === filter.status)
      .filter((item) => !filter.phone || item.client.phone === filter.phone)
      .sort((a, b) => b.number - a.number);

  const report = (action: BulkReport['action'], items: BulkReportItem[]): BulkReport => ({
    action,
    done: items.filter((item) => item.result === 'DONE').length,
    skipped: items.filter((item) => item.result === 'SKIPPED').length,
    failed: items.filter((item) => item.result === 'FAILED').length,
    items,
  });

  const handle = async (call: Call): Promise<Response> => {
    const [pathname = '', search = ''] = call.path.split('?');
    const query = new URLSearchParams(search);

    if (pathname === '/admin/requests' && call.method === 'GET') {
      const page = Number(query.get('page') ?? 1);
      const pageSize = Number(query.get('pageSize') ?? 20);
      const all = scope({
        archived: query.get('archived') === 'true',
        status: query.get('status') ?? undefined,
        phone: query.get('phone') ?? undefined,
      });
      if (query.get('sort') === 'createdAt:asc') all.reverse();
      return json(200, {
        items: all
          .slice((page - 1) * pageSize, page * pageSize)
          .map(({ hasQuote: _q, hasDecision: _d, ...item }) => item),
        total: all.length,
        page,
        pageSize,
        counts: {
          active: mock.requests.filter((item) => item.archivedAt === null).length,
          archive: mock.requests.filter((item) => item.archivedAt !== null).length,
        },
      });
    }

    const one = /^\/admin\/requests\/([0-9a-f-]{36})$/.exec(pathname);
    if (one && call.method === 'GET') {
      const item = mock.requests.find((request) => request.id === one[1]);
      return item ? json(200, card(item)) : apiError(404, 'NOT_FOUND');
    }

    const bulk = /^\/admin\/requests\/bulk\/(archive|restore|delete|preview)$/.exec(pathname);
    if (bulk && call.method === 'POST') {
      const override = await mock.override?.(call);
      if (override) return override;
      const action = bulk[1];
      const body = call.body as {
        ids?: string[];
        filter?: { archived: boolean; status?: string; phone?: string };
        expectedTotal?: number;
      };
      const targets = body.ids
        ? body.ids
        : scope(body.filter ?? { archived: false }).map((item) => item.id);

      if (action === 'preview') {
        const found = targets
          .map((id) => mock.requests.find((item) => item.id === id))
          .filter((item): item is MockRequest => item !== undefined);
        const byStatus = Object.fromEntries(
          ['NEW', 'IN_PROGRESS', 'NEEDS_INFO', 'QUOTE_READY', 'ACCEPTED', 'REJECTED'].map((s) => [
            s,
            found.filter((item) => item.status === s).length,
          ]),
        );
        const flagged = found
          .filter((item) => item.hasQuote || item.hasDecision)
          .sort((a, b) => b.number - a.number);
        return json(200, {
          total: found.length,
          byStatus,
          flagged: flagged.slice(0, 10).map((item) => ({
            id: item.id,
            number: item.number,
            status: item.status,
            hasQuote: item.hasQuote,
            hasDecision: item.hasDecision,
          })),
          flaggedTotal: flagged.length,
        });
      }

      if (!body.ids) {
        if (targets.length > 500) {
          return apiError(422, 'SELECTION_TOO_LARGE', [
            { field: 'total', code: 'TOO_LARGE', value: targets.length },
            { field: 'limit', code: 'MAX', value: 500 },
          ]);
        }
        if (body.expectedTotal !== targets.length) {
          return apiError(409, 'SELECTION_CHANGED', [
            { field: 'total', code: 'MISMATCH', value: targets.length },
          ]);
        }
      }

      const items: BulkReportItem[] = targets.map((id) => {
        const item = mock.requests.find((request) => request.id === id);
        if (!item) {
          return { id, number: null, result: 'SKIPPED', code: 'NOT_FOUND', filesNotDeleted: 0 };
        }
        const base = { id, number: item.number, filesNotDeleted: 0 };
        if (action === 'archive') {
          if (item.archivedAt) return { ...base, result: 'SKIPPED', code: 'ALREADY_ARCHIVED' };
          item.archivedAt = '2026-12-02T10:05:00.000Z';
          item.archivedBy = { id: 'a1', fullName: 'Анна Админова' };
        } else if (action === 'restore') {
          if (!item.archivedAt) return { ...base, result: 'SKIPPED', code: 'NOT_ARCHIVED' };
          item.archivedAt = null;
          item.archivedBy = null;
        } else {
          mock.requests = mock.requests.filter((request) => request.id !== id);
        }
        return { ...base, result: 'DONE', code: null };
      });
      const name = action === 'archive' ? 'ARCHIVE' : action === 'restore' ? 'RESTORE' : 'DELETE';
      return json(200, report(name, items));
    }

    return json(200, {});
  };

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^.*\/api\/v1/, '');
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    mock.calls.push(call);
    return handle(call);
  }) as unknown as typeof fetch;

  return mock;
}

export function isOpen(status: RequestStatus): boolean {
  return OPEN.includes(status);
}
