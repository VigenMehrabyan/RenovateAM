import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import { installChatMock } from '@/features/chat/mock/chat-mock-server';
import { installAdminMock, makeRequest } from './admin-mock';
import { LIVE } from './fixtures/admin-live';
import { makeUser, renderWithProviders } from './render';

/**
 * Сверка мока с живым API (план 2026-12-admin-archive-delete, §4.3).
 *
 * `fixtures/admin-live.ts` снят с локально запущенного сервера. Первая
 * группа держит мок в той же форме, что сервер: разойдутся ключи, тест
 * красный, и это значит «мок стал вторым контрактом». Вторая рисует экраны
 * прямо по живым ответам.
 */
const keys = (value: object): string[] => Object.keys(value).sort();

async function mockJson(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/v1${path}`, init);
  return (await response.json()) as Record<string, unknown>;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

describe('мок админки той же формы, что живой сервер', () => {
  it('очередь, строка очереди и счётчики вкладок', async () => {
    installAdminMock([makeRequest(1)]);
    const queue = await mockJson('/admin/requests?archived=false');
    expect(keys(queue)).toEqual(keys(LIVE.queueArchive));
    expect(keys((queue.items as object[])[0] as object)).toEqual(keys(LIVE.queueArchive.items[0]));
    expect(keys(queue.counts as object)).toEqual(keys(LIVE.queueArchive.counts));
  });

  it('предпросмотр и отчёт операции', async () => {
    const mock = installAdminMock([makeRequest(1, { status: 'QUOTE_READY', hasQuote: true })]);
    const preview = await mockJson(
      '/admin/requests/bulk/preview',
      post({ filter: { archived: false } }),
    );
    expect(keys(preview)).toEqual(keys(LIVE.previewActive));
    expect(keys(preview.byStatus as object)).toEqual(keys(LIVE.previewActive.byStatus));
    expect(keys((preview.flagged as object[])[0] as object)).toEqual(
      keys(LIVE.previewActive.flagged[0]),
    );

    const report = await mockJson(
      '/admin/requests/bulk/archive',
      post({ ids: [mock.requests[0]?.id, '00000000-0000-4000-8000-000000000999'] }),
    );
    expect(keys(report)).toEqual(keys(LIVE.reportSkipped));
    const ghost = (report.items as Array<Record<string, unknown>>)[1];
    expect(ghost).toEqual({ ...LIVE.reportSkipped.items[1] });
  });

  it('409 SELECTION_CHANGED: число в details[0].value', async () => {
    installAdminMock([makeRequest(1)]);
    const body = await mockJson(
      '/admin/requests/bulk/delete',
      post({ filter: { archived: false }, expectedTotal: 5 }),
    );
    const error = body.error as { code: string; details: object[] };
    expect(error.code).toBe(LIVE.selectionChanged.error.code);
    expect(keys(error.details[0] as object)).toEqual(keys(LIVE.selectionChanged.error.details[0]));
  });

  it('карточка: всё, что даёт мок, есть и у сервера, журнал той же формы', async () => {
    const mock = installAdminMock([makeRequest(1)]);
    const card = await mockJson(`/admin/requests/${mock.requests[0]?.id}`);
    for (const key of keys(card)) expect(keys(LIVE.card)).toContain(key);
    expect(keys(LIVE.card.statusLog[0])).toEqual([
      'actorDeleted',
      'actorId',
      'actorName',
      'comment',
      'createdAt',
      'fromStatus',
      'id',
      'manual',
      'toStatus',
    ]);
  });

  it('строка лида в моке чата той же формы, что у сервера', async () => {
    const chat = installChatMock();
    try {
      const created = (await (
        await chat.server.fetch('/api/v1/chat/sessions', post({ locale: 'RU' }))
      ).json()) as { sessionId: string };
      await chat.server.fetch(
        `/api/v1/chat/sessions/${created.sessionId}/contacts`,
        post({ name: 'Ани', email: 'ani@example.am', phone: '099099457' }),
      );
      const list = (await (await chat.server.fetch('/api/v1/admin/chat/sessions')).json()) as {
        items: object[];
      };
      expect(keys(list)).toEqual(keys(LIVE.chatSessions));
      expect(keys(list.items[0] as object)).toEqual(keys(LIVE.chatSessions.items[0]));
    } finally {
      chat.restore();
    }
  });
});

/** Отвечает живыми фикстурами по пути запроса. */
function serveLive(routes: Record<string, unknown>): void {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path =
      String(input)
        .replace(/^.*\/api\/v1/, '')
        .split('?')[0] ?? '';
    const body = routes[path] ?? {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      counts: { active: 0, archive: 0 },
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

describe('экраны по живым ответам', () => {
  // Живой профиль владельца: права ровно те, что отдал сервер.
  const ADMIN = makeUser({ role: 'SUPER_ADMIN', permissions: LIVE.me.permissions });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('вкладка «Архив»: дата и кто архивировал', async () => {
    serveLive({ '/admin/requests': LIVE.queueArchive });
    renderWithProviders(<App />, { route: '/admin?tab=archive', user: ADMIN });
    const link = await screen.findByRole('link', {
      name: `Открыть заявку № ${LIVE.queueArchive.items[0].number}`,
    });
    const row = link.closest('tr') as HTMLElement;
    expect(
      within(row).getByText(LIVE.queueArchive.items[0].archivedBy.fullName),
    ).toBeInTheDocument();
  });

  it('карточка: автор перехода и «вручную» из живого журнала', async () => {
    serveLive({ [`/admin/requests/${LIVE.card.id}`]: LIVE.card });
    renderWithProviders(<App />, { route: `/admin/requests/${LIVE.card.id}`, user: ADMIN });
    const log = (await screen.findByText('Журнал статусов')).parentElement as HTMLElement;
    const manual = LIVE.card.statusLog.find((entry) => entry.manual);
    expect(within(log).getAllByText('вручную').length).toBeGreaterThan(0);
    expect(log).toHaveTextContent(manual?.actorName ?? '');
    // Живой автор не удалён: пометки «(удалён)» нет.
    expect(log).not.toHaveTextContent('(удалён)');
  });

  it('диалог удаления по живому предпросмотру', async () => {
    serveLive({
      '/admin/requests': { ...LIVE.queueArchive, items: LIVE.queueArchive.items.slice(0, 1) },
      '/admin/requests/bulk/preview': LIVE.previewActive,
    });
    renderWithProviders(<App />, { route: '/admin?tab=archive', user: ADMIN });
    await userEvent.click(
      await screen.findByRole('checkbox', {
        name: `Выбрать заявку № ${LIVE.queueArchive.items[0].number}`,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      await within(dialog).findByText(
        `Со сметой или решением клиента: ${LIVE.previewActive.flaggedTotal}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        LIVE.previewActive.flagged.map((item) => `№ ${item.number}`).join(', '),
      ),
    ).toBeInTheDocument();
  });
});
