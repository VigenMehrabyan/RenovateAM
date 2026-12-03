/**
 * Обязательная смена временного пароля (план 2026-12-admin-users, Р-4, Р-10;
 * дизайн §6; критерии К-Б.5, К-Б.6, К-Б.9, К-Б.12).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import type { AuthUser } from '@/lib/api-types';
import { setAccessToken } from '@/lib/http';
import { makeUser, renderWithProviders } from './render';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const PENDING: AuthUser = makeUser({
  id: 'u-new',
  role: 'ADMIN',
  fullName: 'Нарек Акопян',
  email: 'narek@renovateam.am',
  mustChangePassword: true,
});
const CHANGED: AuthUser = { ...PENDING, mustChangePassword: false };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function apiError(status: number, code: string, details?: unknown[]): Response {
  return json(status, { error: { code, message: code, details, requestId: 'mock' } });
}

/**
 * Сервер по контракту: при флаге любой непубличный запрос, кроме `me` и
 * `change-password`, отвечает `403 PASSWORD_CHANGE_REQUIRED`.
 */
function installAuthMock(options: {
  me?: () => AuthUser;
  login?: (body: { email: string; password: string }) => Response;
  changePassword?: (body: {
    currentPassword: string;
    newPassword: string;
  }) => Response | Promise<Response>;
  flagged?: () => boolean;
}): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
    const call = { method: (init?.method ?? 'GET').toUpperCase(), path, body };
    calls.push(call);
    if (path === '/auth/me')
      return json(200, {
        ...(options.me?.() ?? PENDING),
        phone: '+37491000000',
        address: 'Yerevan',
      });
    if (path === '/auth/login') {
      return (
        options.login?.(body as { email: string; password: string }) ??
        json(200, { accessToken: 'token-1', user: PENDING })
      );
    }
    if (path === '/auth/change-password') {
      return (
        (await options.changePassword?.(
          body as { currentPassword: string; newPassword: string },
        )) ?? json(200, { accessToken: 'token-2', user: CHANGED })
      );
    }
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    if (options.flagged?.()) return apiError(403, 'PASSWORD_CHANGE_REQUIRED');
    if (path.startsWith('/admin/requests')) {
      return json(200, {
        items: [],
        total: 0,
        page: 1,
        pageSize: 20,
        counts: { active: 0, archive: 0 },
      });
    }
    return json(200, []);
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  window.sessionStorage.clear();
  setAccessToken(null);
});

async function fillAndSubmit(current: string, next: string, repeat = next): Promise<void> {
  if (current) await userEvent.type(screen.getByLabelText('Временный пароль из письма'), current);
  if (next) await userEvent.type(screen.getByLabelText('Новый пароль'), next);
  if (repeat) await userEvent.type(screen.getByLabelText('Повторите новый пароль'), repeat);
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
}

describe('вход с временным паролем (К-Б.6)', () => {
  it('после входа сразу экран смены, в шапке только «Выйти»', async () => {
    installAuthMock({});
    renderWithProviders(<App />, { route: '/login', user: null });
    await userEvent.type(await screen.findByLabelText('E-mail'), 'narek@renovateam.am');
    await userEvent.type(screen.getByLabelText('Пароль'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByRole('heading', { name: 'Задайте свой пароль' })).toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).queryByRole('navigation')).toBeNull();
    expect(within(header).queryByRole('button', { name: 'Меню' })).toBeNull();
    expect(within(header).queryByRole('link', { name: 'Админка' })).toBeNull();
    expect(within(header).queryByRole('link', { name: 'Узнать цену' })).toBeNull();
    const logout = within(header).getByRole('button', { name: 'Выйти' });
    // «Выйти» видна на любой ширине, а не только от 1024 px.
    expect(logout.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(screen.getByText('narek@renovateam.am', { selector: 'span' })).toBeInTheDocument();
  });

  it.each(['/admin', '/admin/requests/140', '/admin/staff', '/cabinet', '/requests/new'])(
    'адрес %s ведёт на смену пароля с пояснением',
    async (route) => {
      installAuthMock({ flagged: () => true });
      renderWithProviders(<App />, { route, user: PENDING });
      expect(
        await screen.findByRole('heading', { name: 'Задайте свой пароль' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Сначала задайте свой пароль. Потом откроется страница, которую вы открывали.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Нет доступа' })).toBeNull();
    },
  );

  it('403 PASSWORD_CHANGE_REQUIRED на открытом экране уводит на смену пароля', async () => {
    let flagged = false;
    installAuthMock({ flagged: () => flagged, me: () => (flagged ? PENDING : CHANGED) });
    renderWithProviders(<App />, { route: '/admin', user: CHANGED });
    expect(await screen.findByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();

    // Владелец выпустил новый пароль, пока экран был открыт.
    flagged = true;
    await userEvent.click(screen.getByRole('link', { name: 'Лиды' }));
    expect(await screen.findByRole('heading', { name: 'Задайте свой пароль' })).toBeInTheDocument();
  });

  it('без признака временного пароля экран смены уводит в админку', async () => {
    installAuthMock({ me: () => CHANGED });
    renderWithProviders(<App />, { route: '/change-password', user: CHANGED });
    expect(await screen.findByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
  });

  it('истёкший временный пароль на входе: предупреждение и путь к восстановлению (К-Б.5)', async () => {
    const calls = installAuthMock({ login: () => apiError(403, 'TEMP_PASSWORD_EXPIRED') });
    renderWithProviders(<App />, { route: '/login', user: null });
    await userEvent.type(await screen.findByLabelText('E-mail'), 'narek@renovateam.am');
    await userEvent.type(screen.getByLabelText('Пароль'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.click(screen.getByRole('button', { name: 'Войти' }));

    const notice = await screen.findByText('Срок временного пароля истёк');
    const block = notice.closest('[role="status"]') as HTMLElement;
    expect(block).toHaveTextContent('Попросите владельца отправить новый пароль');
    expect(within(block).getByRole('link', { name: 'Восстановить пароль' })).toHaveAttribute(
      'href',
      '/forgot',
    );
    expect(screen.getByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path === '/auth/me')).toHaveLength(0);
  });
});

describe('экран смены пароля (К-Б.8, К-Б.9, К-Б.12)', () => {
  async function open(changePassword?: Parameters<typeof installAuthMock>[0]['changePassword']) {
    // Сервер снимает признак только после успешной смены.
    let changed = false;
    const calls = installAuthMock({
      changePassword: async (body) => {
        const response =
          (await changePassword?.(body)) ?? json(200, { accessToken: 'token-2', user: CHANGED });
        if (response.ok) changed = true;
        return response;
      },
      flagged: () => !changed,
      me: () => (changed ? CHANGED : PENDING),
    });
    renderWithProviders(<App />, { route: '/change-password', user: PENDING });
    await screen.findByRole('heading', { name: 'Задайте свой пароль' });
    return calls;
  }

  const changeCalls = (calls: Call[]): Call[] =>
    calls.filter((call) => call.path === '/auth/change-password');

  it('правила видны сразу и отмечаются по мере ввода; кириллица не буква', async () => {
    await open();
    const rules = screen.getByRole('list', { name: 'Требования к паролю' });
    const items = within(rules).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Не короче 8 символов: не выполнено',
      'Хотя бы одна латинская буква (A-Z): не выполнено',
      'Хотя бы одна цифра: не выполнено',
    ]);
    expect(screen.getByLabelText('Новый пароль')).toHaveAttribute(
      'aria-describedby',
      'newPassword-rules',
    );

    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Пароль123');
    expect(items.map((item) => item.getAttribute('data-state'))).toEqual(['met', 'pending', 'met']);
  });

  it('без текущего пароля, со слабым или совпадающим новым запрос не уходит', async () => {
    const calls = await open();
    await fillAndSubmit('', 'Parol123');
    expect(await screen.findByText('Придумайте пароль')).toBeInTheDocument();
    expect(screen.getByLabelText('Временный пароль из письма')).toHaveFocus();

    await userEvent.type(screen.getByLabelText('Временный пароль из письма'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.clear(screen.getByLabelText('Новый пароль'));
    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Пароль123');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    expect(
      await screen.findByText('Нужны хотя бы одна латинская буква (A-Z) и одна цифра'),
    ).toBeInTheDocument();
    // После попытки невыполненное правило помечено крестиком.
    const letter = within(screen.getByRole('list', { name: 'Требования к паролю' })).getAllByRole(
      'listitem',
    )[1];
    expect(letter).toHaveAttribute('data-state', 'failed');

    await userEvent.clear(screen.getByLabelText('Новый пароль'));
    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.clear(screen.getByLabelText('Повторите новый пароль'));
    await userEvent.type(screen.getByLabelText('Повторите новый пароль'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    expect(
      await screen.findByText('Новый пароль совпадает с временным. Придумайте другой.'),
    ).toBeInTheDocument();
    expect(changeCalls(calls)).toHaveLength(0);
  });

  it('неверный текущий пароль: ошибка у поля, поле очищено, фокус в нём', async () => {
    await open(() =>
      apiError(422, 'CURRENT_PASSWORD_WRONG', [{ field: 'currentPassword', code: 'WRONG' }]),
    );
    await fillAndSubmit('wrong-pass1', 'Parol123');
    expect(await screen.findByText('Неверный текущий пароль.')).toBeInTheDocument();
    const current = screen.getByLabelText('Временный пароль из письма');
    expect(current).toHaveValue('');
    expect(current).toHaveFocus();
  });

  it('успех: остаётся внутри без повторного входа, попадает в админку', async () => {
    const calls = await open();
    await fillAndSubmit('Xk7pQ2mZ9aRt4w', 'Parol123');
    expect(await screen.findByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(screen.getByText('Пароль сохранён.')).toBeInTheDocument();
    expect(changeCalls(calls)[0]?.body).toEqual({
      currentPassword: 'Xk7pQ2mZ9aRt4w',
      newPassword: 'Parol123',
    });
    expect(calls.filter((call) => call.path === '/auth/login')).toHaveLength(0);
    // Шапка снова с меню.
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Админка' }),
    ).toBeInTheDocument();
  });

  it('двойное нажатие «Сохранить пароль» даёт один запрос', async () => {
    let release: () => void = () => undefined;
    const calls = await open(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(200, { accessToken: 'token-2', user: CHANGED }));
        }),
    );
    await userEvent.type(screen.getByLabelText('Временный пароль из письма'), 'Xk7pQ2mZ9aRt4w');
    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Parol123');
    await userEvent.type(screen.getByLabelText('Повторите новый пароль'), 'Parol123');
    const submit = screen.getByRole('button', { name: 'Сохранить пароль' });
    act(() => {
      submit.click();
      submit.click();
    });
    await waitFor(() => expect(changeCalls(calls)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(changeCalls(calls)).toHaveLength(1);
    await act(async () => release());
  });

  it('срок вышел, пока вводил: форма заменяется путём к восстановлению', async () => {
    await open(() => apiError(403, 'TEMP_PASSWORD_EXPIRED'));
    await fillAndSubmit('Xk7pQ2mZ9aRt4w', 'Parol123');
    expect(await screen.findByText('Срок временного пароля истёк')).toBeInTheDocument();
    expect(screen.queryByLabelText('Новый пароль')).toBeNull();
    expect(screen.getByRole('button', { name: 'Восстановить пароль' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Выйти' }).length).toBeGreaterThan(0);
  });
});
