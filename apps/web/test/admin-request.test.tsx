import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import type { RequestResponse } from '@/lib/api-types';
import { makeUser, renderWithProviders } from './render';

const card: RequestResponse = {
  id: 'r1',
  number: 101,
  status: 'IN_PROGRESS',
  address: 'Ереван, Маштоца 10',
  needsManual: false,
  comment: null,
  createdAt: '2026-09-01T10:00:00Z',
  updatedAt: '2026-09-02T10:00:00Z',
  estimate: {
    id: 'e1',
    rateVersionId: 'v1',
    areaSqm: 80,
    objectType: 'APARTMENT',
    workScope: 'TURNKEY',
    finishPackage: 'STANDARD',
    condition: 'NEW_BUILDING',
    ceilingHeight: 'UP_TO_3M',
    amountBase: 4_800_000,
    amountMin: 4_080_000,
    amountMax: 5_520_000,
    needsManualReview: false,
    createdAt: '2026-09-01T10:00:00Z',
    expiresAt: '2026-10-01T10:00:00Z',
  },
  files: [],
  quote: null,
  decision: null,
  statusLog: [],
  client: {
    id: 'u1',
    fullName: 'Արամ Պետրոսյան',
    email: 'aram@example.am',
    phone: '+37411000001',
    address: 'Ереван, Абовяна 5',
  },
};

/** Отдаёт карточку заявки на любой запрос. */
function mockCard(overrides: Partial<RequestResponse> = {}): void {
  const body = { ...card, ...overrides };
  globalThis.fetch = vi.fn().mockImplementation(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify(body),
      json: async () => body,
    }),
  ) as unknown as typeof fetch;
}

beforeEach(() => {
  mockCard();
  window.sessionStorage.clear();
});

describe('карточка заявки в админке', () => {
  /**
   * Регрессия сквозного прогона: API клал параметры расчёта вложенно
   * (`estimate.input.*`), фронт читал их плоско — и сметчик видел
   * `calculator.objectTypeOptions.undefined` вместо «Квартира», а площадь
   * оставалась пустой.
   */
  it('параметры расчёта выводятся подписями, а не ключами i18n', async () => {
    renderWithProviders(<App />, {
      route: '/admin/requests/r1',
      user: makeUser({ role: 'ESTIMATOR' }),
    });

    expect(await screen.findByText('Квартира')).toBeInTheDocument();
    expect(screen.getByText('Под ключ')).toBeInTheDocument();
    expect(screen.getByText('Стандартный')).toBeInTheDocument();
    expect(screen.getByText('Новостройка')).toBeInTheDocument();
    expect(screen.getByText('80 м²')).toBeInTheDocument();
    expect(screen.queryByText(/calculator\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
  });

  it('адрес объекта берётся из заявки, а контактный — из профиля клиента', async () => {
    renderWithProviders(<App />, {
      route: '/admin/requests/r1',
      user: makeUser({ role: 'ESTIMATOR' }),
    });

    expect(await screen.findByText('Ереван, Маштоца 10')).toBeInTheDocument();
    expect(screen.getByText('Ереван, Абовяна 5')).toBeInTheDocument();
    expect(screen.getByText('Контактный адрес')).toBeInTheDocument();
  });

  /**
   * Регрессия: сметчик выбирал «Смета готова» без загруженной сметы, получал
   * 409 и общий текст «Такой переход статуса запрещён». Теперь вариант
   * выключен заранее и подписан причиной.
   */
  it('без сметы статус «Смета готова» недоступен и объяснён', async () => {
    mockCard({ status: 'IN_PROGRESS', quote: null });
    renderWithProviders(<App />, {
      route: '/admin/requests/r1',
      user: makeUser({ role: 'ESTIMATOR' }),
    });

    const select = await screen.findByLabelText('Новый статус');
    const quoteReady = within(select).getByRole('option', { name: /Смета готова/ });
    expect(quoteReady).toBeDisabled();
    expect(quoteReady).toHaveTextContent('сметы ещё нет');
    expect(
      screen.getByText('Статус «Смета готова» недоступен: сначала загрузите PDF-смету выше.'),
    ).toBeInTheDocument();
    // По умолчанию выбран статус, который действительно доступен.
    expect((select as HTMLSelectElement).value).toBe('NEEDS_INFO');

    // Отправка невозможна: запроса на смену статуса не происходит.
    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }));
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls.some((call) => String(call[0]).includes('/status'))).toBe(false);
  });

  it('со сметой статус «Смета готова» доступен', async () => {
    mockCard({
      status: 'IN_PROGRESS',
      quote: { id: 'q1', totalAmount: 5_100_000, createdAt: '2026-09-03T10:00:00Z' },
    });
    renderWithProviders(<App />, {
      route: '/admin/requests/r1',
      user: makeUser({ role: 'ESTIMATOR' }),
    });

    const select = await screen.findByLabelText('Новый статус');
    expect(within(select).getByRole('option', { name: 'Смета готова' })).not.toBeDisabled();
    expect(screen.queryByText(/сначала загрузите PDF-смету/)).not.toBeInTheDocument();
  });

  /**
   * Регрессия: комментарий клиента к заявке выводился без подписи, и сметчик
   * принимал его за запись коллеги.
   */
  it('комментарий из заявки подписан как комментарий клиента', async () => {
    mockCard({ comment: 'Готово' });
    renderWithProviders(<App />, {
      route: '/admin/requests/r1',
      user: makeUser({ role: 'ESTIMATOR' }),
    });

    expect(await screen.findByText('Комментарий клиента к заявке')).toBeInTheDocument();
    expect(screen.getByText('Готово')).toBeInTheDocument();
    expect(screen.queryByText(/Комментарий сметчика/)).not.toBeInTheDocument();
  });
});

/* ------------------- архив, удаление, любой статус (2026-12) ------------------- */

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

/**
 * Карточка с журналом вызовов: ответ на операции задаёт тест. Формы ответов
 * по контракту плана 2026-12-admin-archive-delete, §3.
 */
function mockAdminCard(
  overrides: Partial<RequestResponse> = {},
  respond: (sent: Sent) => { status: number; body: unknown } | null = () => null,
): Sent[] {
  const sent: Sent[] = [];
  const body = { ...card, ...overrides };
  globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const call: Sent = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: String(input).replace(/^.*\/api\/v1/, ''),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    sent.push(call);
    const custom = respond(call);
    const reply = custom ?? {
      status: 200,
      body: call.path.startsWith('/admin/requests?')
        ? { items: [], total: 0, page: 1, pageSize: 20, counts: { active: 0, archive: 0 } }
        : body,
    };
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as unknown as typeof fetch;
  return sent;
}

const ADMIN = makeUser({ role: 'ADMIN' });
const ESTIMATOR = makeUser({ role: 'ESTIMATOR' });

describe('карточка: смена статуса по правам', () => {
  it('админу предлагаются все пять статусов, кроме текущего, «Переходов нет» никогда', async () => {
    mockAdminCard({ status: 'ACCEPTED' });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    const select = await screen.findByLabelText('Новый статус');
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options).toEqual([
      'Новая',
      'В работе',
      'Нужны данные',
      'Смета готова: сметы ещё нет',
      'Отклонена',
    ]);
    expect(screen.queryByText('Статус терминальный, переходов нет.')).toBeNull();
  });

  it('сметчику в терминальном статусе: «Переходов нет», как раньше', async () => {
    mockAdminCard({ status: 'ACCEPTED' });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ESTIMATOR });
    expect(await screen.findByText('Статус терминальный, переходов нет.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Новый статус')).toBeNull();
  });

  it('сметчику граф: из «В работе» без «Принята» и «Отклонена»', async () => {
    mockAdminCard({ status: 'IN_PROGRESS' });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ESTIMATOR });
    const select = await screen.findByLabelText('Новый статус');
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    expect(within(select).queryByRole('option', { name: 'Принята' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить навсегда' })).toBeNull();
    expect(screen.queryByText('Действия с заявкой')).toBeNull();
  });

  it('админ: «Принята» без комментария не отправляется, подпись говорит, что увидит клиент', async () => {
    const sent = mockAdminCard({ status: 'QUOTE_READY' });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    const select = await screen.findByLabelText('Новый статус');
    await userEvent.selectOptions(select, 'ACCEPTED');
    expect(screen.getByLabelText(/Комментарий для клиента/)).toBeInTheDocument();
    expect(screen.getByText('обязательно')).toBeInTheDocument();
    expect(
      screen.getByText('Клиент увидит его в истории заявки. Внутренние заметки сюда не пишите.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Вы ставите статус за клиента/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }));
    expect(screen.getByText('Для этого статуса комментарий обязателен.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Комментарий для клиента/)).toHaveFocus();
    expect(sent.some((call) => call.path.endsWith('/status'))).toBe(false);

    await userEvent.type(
      screen.getByLabelText(/Комментарий для клиента/),
      'Подтвердил по телефону',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }));
    await waitFor(() => expect(sent.some((call) => call.path.endsWith('/status'))).toBe(true));
    expect(sent.find((call) => call.path.endsWith('/status'))?.body).toEqual({
      to: 'ACCEPTED',
      comment: 'Подтвердил по телефону',
    });
  });

  it('админ: выход из «Отклонена» тоже требует комментарий, подсказки про обсуждение', async () => {
    mockAdminCard({
      status: 'REJECTED',
      decision: {
        result: 'REJECTED',
        reason: 'TOO_EXPENSIVE',
        comment: null,
        createdAt: '2026-09-03T10:00:00Z',
      },
    });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    const select = await screen.findByLabelText('Новый статус');
    await userEvent.selectOptions(select, 'IN_PROGRESS');
    expect(screen.getByText('обязательно')).toBeInTheDocument();
    expect(screen.getByText('Обсуждение снова откроется.')).toBeInTheDocument();
    expect(screen.getByText(/Решение клиента будет снято/)).toBeInTheDocument();
  });

  it('админ: при выборе «Отклонена» подсказка, что обсуждение закроется', async () => {
    mockAdminCard({ status: 'IN_PROGRESS' });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    await userEvent.selectOptions(await screen.findByLabelText('Новый статус'), 'REJECTED');
    expect(screen.getByText('Обсуждение закроется для всех.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Новый статус'), 'NEW');
    expect(screen.queryByText('Обсуждение закроется для всех.')).toBeNull();
    expect(screen.queryByText('обязательно')).toBeNull();
  });

  it('409 INVALID_STATUS_TRANSITION: текст по коду и карточка перезапрошена', async () => {
    const sent = mockAdminCard({ status: 'IN_PROGRESS' }, (call) =>
      call.path.endsWith('/status')
        ? {
            status: 409,
            body: { error: { code: 'INVALID_STATUS_TRANSITION', message: 'x', requestId: 'r' } },
          }
        : null,
    );
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    await userEvent.selectOptions(await screen.findByLabelText('Новый статус'), 'NEW');
    const before = sent.filter((call) => call.path === '/admin/requests/r1').length;
    await userEvent.click(screen.getByRole('button', { name: 'Сменить статус' }));
    expect(await screen.findByText('Такой переход статуса запрещён.')).toBeInTheDocument();
    await waitFor(() =>
      expect(sent.filter((call) => call.path === '/admin/requests/r1').length).toBeGreaterThan(
        before,
      ),
    );
  });
});

describe('карточка: журнал статусов', () => {
  it('админ видит ФИО автора и пометку «вручную»', async () => {
    mockAdminCard({
      statusLog: [
        {
          id: 'l1',
          fromStatus: 'NEW',
          toStatus: 'IN_PROGRESS',
          actorId: 'a',
          actorName: 'Анна Админова',
          manual: false,
          comment: null,
          createdAt: '2026-11-27T09:12:00Z',
        },
        {
          id: 'l2',
          fromStatus: 'IN_PROGRESS',
          toStatus: 'ACCEPTED',
          actorId: 'a',
          actorName: 'Анна Админова',
          manual: true,
          comment: 'Подтвердил по телефону',
          createdAt: '2026-11-28T09:12:00Z',
        },
        {
          id: 'l3',
          fromStatus: 'ACCEPTED',
          toStatus: 'IN_PROGRESS',
          actorId: null,
          actorName: null,
          manual: true,
          comment: 'Вернули',
          createdAt: '2026-11-29T09:12:00Z',
        },
      ],
    });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    const log = (await screen.findByText('Журнал статусов')).parentElement as HTMLElement;
    const entries = within(log).getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent('Анна Админова');
    expect(within(entries[0] as HTMLElement).queryByText('вручную')).toBeNull();
    expect(within(entries[1] as HTMLElement).getByText('вручную')).toBeInTheDocument();
    expect(entries[1]).toHaveTextContent('Анна Админова');
    // Автор неизвестен: ни имени, ни висящей запятой.
    expect(entries[2]?.textContent).not.toMatch(/,\s*$/);
    expect(within(entries[2] as HTMLElement).getByText('вручную')).toBeInTheDocument();
  });

  it('удалённый сотрудник: имя на месте и пометка «(удалён)» (К-Е.5)', async () => {
    mockAdminCard({
      statusLog: [
        {
          id: 'l1',
          fromStatus: 'NEW',
          toStatus: 'IN_PROGRESS',
          actorId: 'gone',
          actorName: 'Нарек Акопян',
          actorDeleted: true,
          manual: false,
          comment: null,
          createdAt: '2026-11-27T09:12:00Z',
        },
        {
          id: 'l2',
          fromStatus: 'IN_PROGRESS',
          toStatus: 'NEEDS_INFO',
          actorId: 'a',
          actorName: 'Анна Админова',
          actorDeleted: false,
          manual: false,
          comment: null,
          createdAt: '2026-11-28T09:12:00Z',
        },
      ],
    });
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    const log = (await screen.findByText('Журнал статусов')).parentElement as HTMLElement;
    const entries = within(log).getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent('Нарек Акопян (удалён)');
    expect(entries[1]).toHaveTextContent('Анна Админова');
    expect(entries[1]).not.toHaveTextContent('(удалён)');
  });
});

describe('карточка: архив и удаление', () => {
  it('архивная заявка: плашка с автором, возврат, ссылка «К очереди» ведёт в архив', async () => {
    const sent = mockAdminCard(
      {
        archivedAt: '2026-12-02T10:05:00Z',
        archivedBy: { id: 'a1', fullName: 'Анна Админова' },
      },
      (call) =>
        call.path.endsWith('/bulk/restore')
          ? {
              status: 200,
              body: {
                action: 'RESTORE',
                done: 1,
                skipped: 0,
                failed: 0,
                items: [{ id: 'r1', number: 101, result: 'DONE', code: null, filesNotDeleted: 0 }],
              },
            }
          : null,
    );
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    expect(await screen.findByText('Заявка в архиве')).toBeInTheDocument();
    expect(screen.getByText(/Анна Админова/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К очереди' })).toHaveAttribute(
      'href',
      '/admin?tab=archive',
    );
    // На архивной заявке нет «В архив», удаление есть.
    expect(screen.queryByRole('button', { name: 'В архив' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Удалить навсегда' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Вернуть из архива' }));
    await waitFor(() =>
      expect(sent.find((call) => call.path.endsWith('/bulk/restore'))?.body).toEqual({
        ids: ['r1'],
      }),
    );
    expect(await screen.findByText('Заявка № 101 возвращена из архива')).toBeInTheDocument();
  });

  it('удаление из карточки: диалог без ввода числа, затем очередь и уведомление', async () => {
    const sent = mockAdminCard(
      { quote: { id: 'q1', totalAmount: 5_100_000, createdAt: '2026-09-03T10:00:00Z' } },
      (call) =>
        call.path.endsWith('/bulk/delete')
          ? {
              status: 200,
              body: {
                action: 'DELETE',
                done: 1,
                skipped: 0,
                failed: 0,
                items: [{ id: 'r1', number: 101, result: 'DONE', code: null, filesNotDeleted: 0 }],
              },
            }
          : null,
    );
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Удалить заявку № 101 навсегда?' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('У заявки есть смета.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    // Одна заявка из карточки: предпросмотр не нужен.
    expect(sent.some((call) => call.path.endsWith('/preview'))).toBe(false);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));
    expect(await screen.findByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(await screen.findByText('Заявка № 101 удалена')).toBeInTheDocument();
    expect(sent.find((call) => call.path.endsWith('/bulk/delete'))?.body).toEqual({ ids: ['r1'] });
  });

  it('в архив незакрытую заявку: диалог, затем очередь и «Отменить»', async () => {
    mockAdminCard({ status: 'IN_PROGRESS' }, (call) =>
      call.path.endsWith('/bulk/archive')
        ? {
            status: 200,
            body: {
              action: 'ARCHIVE',
              done: 1,
              skipped: 0,
              failed: 0,
              items: [{ id: 'r1', number: 101, result: 'DONE', code: null, filesNotDeleted: 0 }],
            },
          }
        : null,
    );
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'В архив' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Отправить заявку № 101 в архив?' }),
    ).toBeInTheDocument();
    // Обратимое действие: фокус на подтверждении.
    expect(within(dialog).getByRole('button', { name: 'В архив' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'В архив' }));
    expect(await screen.findByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(await screen.findByText('Заявка № 101 отправлена в архив')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отменить' })).toBeInTheDocument();
  });

  it('404: экран «Заявка не найдена» со ссылкой в очередь', async () => {
    mockAdminCard({}, (call) =>
      call.path === '/admin/requests/r1'
        ? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x', requestId: 'r' } } }
        : null,
    );
    renderWithProviders(<App />, { route: '/admin/requests/r1', user: ESTIMATOR });
    expect(
      await screen.findByRole('heading', { name: 'Заявка не найдена' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('Возможно, её удалили или в ссылке ошибка.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К очереди' })).toHaveAttribute('href', '/admin');
  });
});
