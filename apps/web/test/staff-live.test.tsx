/**
 * Сверка раздела «Сотрудники» и смены пароля с живым API (план
 * 2026-12-admin-users §4.3). `fixtures/staff-live.ts` снят с локально
 * запущенного сервера. Первая группа держит мок той же формы, что сервер:
 * разойдутся ключи, тест красный. Вторая рисует экраны прямо по живым
 * ответам, в том числе по живым ошибкам `409` и `422`.
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import type { AuthUser, Permission } from '@/lib/api-types';
import { STAFF_LIVE } from './fixtures/staff-live';
import { makeUser, renderWithProviders } from './render';
import { installStaffMock, makeOwner, makeStaff } from './staff-mock';

const keys = (value: object): string[] => Object.keys(value).sort();

async function mockJson(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/v1${path}`, init);
  return response.status === 204 ? {} : ((await response.json()) as Record<string, unknown>);
}

const LIVE_ITEM = STAFF_LIVE.list.items[0];

describe('мок раздела той же формы, что живой сервер', () => {
  it('список, строка, права строки, карточка', async () => {
    const member = makeStaff(1);
    installStaffMock([makeOwner(), member]);
    const list = await mockJson('/admin/staff');
    expect(keys(list)).toEqual(keys(STAFF_LIVE.list));
    const item = (list.items as object[])[0] as Record<string, object>;
    expect(keys(item)).toEqual(keys(LIVE_ITEM));
    expect(keys(item.can as object)).toEqual(keys(LIVE_ITEM.can));
    expect(keys(STAFF_LIVE.detailSelf.staff.can)).toEqual(keys(LIVE_ITEM.can));
    const detail = await mockJson(`/admin/staff/${member.id}`);
    expect(keys(detail)).toEqual(keys(STAFF_LIVE.detail));
  });

  it('создание, правка, роль, новый пароль: те же ключи; пароля нет ни в одном', async () => {
    const member = makeStaff(1);
    installStaffMock([makeOwner(), member]);
    const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
    const created = await mockJson(
      '/admin/staff',
      post({ fullName: 'Нарек', email: 'n@example.am', phone: '+37499111222', role: 'ADMIN' }),
    );
    expect(keys(created)).toEqual(keys(STAFF_LIVE.create));
    const updated = await mockJson(`/admin/staff/${member.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ fullName: 'Новое Имя' }),
    });
    expect(keys(updated)).toEqual(keys(STAFF_LIVE.update));
    const role = await mockJson(`/admin/staff/${member.id}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role: 'ADMIN' }),
    });
    expect(keys(role)).toEqual(keys(STAFF_LIVE.roleSame));
    expect(role.changed).toBe(STAFF_LIVE.roleSame.changed);
    const reset = await mockJson(`/admin/staff/${member.id}/temporary-password`, post(undefined));
    expect(keys(reset)).toEqual(keys(STAFF_LIVE.reset));

    for (const live of [STAFF_LIVE.create, STAFF_LIVE.reset, STAFF_LIVE.list, STAFF_LIVE.detail]) {
      expect(JSON.stringify(live)).not.toMatch(/password"\s*:\s*"/i);
    }
  });

  it('409 почты и телефона: те же коды и details', async () => {
    installStaffMock([makeOwner(), makeStaff(1)]);
    const both = await mockJson('/admin/staff', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Другой',
        email: 'staff1@renovateam.am',
        phone: '+37493000001',
        role: 'ADMIN',
      }),
    });
    expect(both.error).toMatchObject({
      code: STAFF_LIVE.errors.create409both.error.code,
      details: STAFF_LIVE.errors.create409both.error.details,
    });
    const phone = await mockJson('/admin/staff', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Другой',
        email: 'other@renovateam.am',
        phone: '+37493000001',
        role: 'ADMIN',
      }),
    });
    expect(phone.error).toMatchObject({
      code: STAFF_LIVE.errors.create409phone.error.code,
      details: STAFF_LIVE.errors.create409phone.error.details,
    });
  });

  it('профиль: mustChangePassword и tempPasswordExpiresAt у всех ролей', () => {
    for (const me of [STAFF_LIVE.meOwner, STAFF_LIVE.meAdmin, STAFF_LIVE.meTemp]) {
      expect(keys(me)).toEqual(
        expect.arrayContaining(['mustChangePassword', 'tempPasswordExpiresAt']),
      );
    }
    expect(STAFF_LIVE.meOwner.permissions).toHaveLength(24);
    expect(STAFF_LIVE.meAdmin.permissions).toHaveLength(16);
    expect(STAFF_LIVE.loginTemp.user.mustChangePassword).toBe(true);
  });
});

/** Отвечает по «МЕТОД путь» или по пути; без записи: пустая очередь. */
function serve(
  routes: Record<string, { status: number; body: unknown }>,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path =
      String(input)
        .replace(/^.*\/api\/v1/, '')
        .split('?')[0] ?? '';
    const route = routes[`${(init?.method ?? 'GET').toUpperCase()} ${path}`] ?? routes[path];
    const { status, body } = route ?? {
      status: 200,
      body: { items: [], total: 0, page: 1, pageSize: 20, counts: { active: 0, archive: 0 } },
    };
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function liveUser(me: { permissions: readonly string[] } & Record<string, unknown>): AuthUser {
  return makeUser({
    ...(me as unknown as Partial<AuthUser>),
    permissions: me.permissions as Permission[],
  });
}

describe('экраны по живым ответам', () => {
  const OWNER = liveUser(STAFF_LIVE.meOwner);

  it('список: своя строка «Это вы» без действий, у прочих статус от сервера', async () => {
    serve({ '/admin/staff': { status: 200, body: STAFF_LIVE.list } });
    renderWithProviders(<App />, { route: '/admin/staff', user: OWNER });
    const table = await screen.findByTestId('staff-table');
    const self = STAFF_LIVE.list.items.find((item) => item.isSelf);
    const selfRow = within(table)
      .getByText(self?.fullName ?? '')
      .closest('tr') as HTMLElement;
    expect(within(selfRow).getByText('Это вы')).toBeInTheDocument();
    expect(within(selfRow).queryByRole('button')).toBeNull();
    const temp = STAFF_LIVE.list.items.find((item) => item.email === 'temp@renovateam.local');
    const tempRow = within(table)
      .getByText(temp?.fullName ?? '')
      .closest('tr') as HTMLElement;
    expect(within(tempRow).getByText('Ждёт смены пароля')).toBeInTheDocument();
    expect(
      within(tempRow).getByRole('button', { name: `Удалить: ${temp?.fullName}` }),
    ).toBeInTheDocument();
  });

  it('живой 422 по всем полям (повторы, code INVALID) ложится на поля', async () => {
    const fetchMock = serve({
      '/admin/staff': { status: 200, body: STAFF_LIVE.list },
      'POST /admin/staff': { status: 422, body: STAFF_LIVE.errors.create422all },
    });
    renderWithProviders(<App />, { route: '/admin/staff/new', user: OWNER });
    // Значения корректны, клиентская проверка их пропускает; ответ сервера
    // подменён живым 422, чтобы проверить разбор его `details`.
    await userEvent.type(await screen.findByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));

    expect(
      await screen.findByText('Только буквы, пробел, дефис, апостроф и точка, в начале буква'),
    ).toBeInTheDocument();
    expect(screen.getByText('Некорректный e-mail')).toBeInTheDocument();
    expect(screen.getByText('Телефон в формате +374XXXXXXXX')).toBeInTheDocument();
    expect(screen.getByLabelText('Имя и фамилия')).toHaveFocus();
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toHaveLength(1);
  });

  it('живой 409 почты и телефона подсвечивает оба поля', async () => {
    serve({
      '/admin/staff': { status: 200, body: STAFF_LIVE.list },
      'POST /admin/staff': { status: 409, body: STAFF_LIVE.errors.create409both },
    });
    renderWithProviders(<App />, { route: '/admin/staff/new', user: OWNER });
    await userEvent.type(await screen.findByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText('Этот адрес уже занят другой учётной записью.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Этот телефон уже указан у другого сотрудника.')).toBeInTheDocument();
  });

  it('живой 422 без роли при одном варианте роли: текст в плашке, а не пустота', async () => {
    serve({
      '/admin/staff': { status: 200, body: STAFF_LIVE.list },
      'POST /admin/staff': { status: 422, body: STAFF_LIVE.errors.create422noRole },
    });
    renderWithProviders(<App />, { route: '/admin/staff/new', user: OWNER });
    await userEvent.type(await screen.findByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(await screen.findByText('Проверьте заполнение полей.')).toBeInTheDocument();
  });

  it('живой 404 карточки: «Сотрудник не найден»', async () => {
    serve({ '/admin/staff/missing': { status: 404, body: STAFF_LIVE.errors.detail404 } });
    renderWithProviders(<App />, { route: '/admin/staff/missing', user: OWNER });
    expect(await screen.findByRole('heading', { name: 'Сотрудник не найден' })).toBeInTheDocument();
  });

  it('живой ADMIN: нет «Ставки» и «Сотрудники», прямой адрес «Нет доступа»', async () => {
    serve({});
    renderWithProviders(<App />, { route: '/admin/staff', user: liveUser(STAFF_LIVE.meAdmin) });
    expect(await screen.findByRole('heading', { name: 'Нет доступа' })).toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).queryByRole('link', { name: 'Ставки' })).toBeNull();
    expect(within(header).queryByRole('link', { name: 'Сотрудники' })).toBeNull();
  });

  it('живой вход с временным паролем и живые ошибки смены пароля', async () => {
    let changeResponse = { status: 422, body: STAFF_LIVE.errors.changeWrong as unknown };
    serve({
      'POST /auth/login': { status: 200, body: STAFF_LIVE.loginTemp },
      '/auth/me': { status: 200, body: STAFF_LIVE.meTemp },
      '/admin/requests': { status: 403, body: STAFF_LIVE.errors.queueTemp403 },
      get 'POST /auth/change-password'() {
        return changeResponse;
      },
    });
    renderWithProviders(<App />, { route: '/login', user: null });
    await userEvent.type(await screen.findByLabelText('E-mail'), 'temp@renovateam.local');
    await userEvent.type(screen.getByLabelText('Пароль'), 'TempPassw0rd');
    await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
    expect(await screen.findByRole('heading', { name: 'Задайте свой пароль' })).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Временный пароль из письма'), 'nope1234');
    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Parol123');
    await userEvent.type(screen.getByLabelText('Повторите новый пароль'), 'Parol123');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    expect(await screen.findByText('Неверный текущий пароль.')).toBeInTheDocument();

    changeResponse = { status: 422, body: STAFF_LIVE.errors.changeSame };
    await userEvent.type(screen.getByLabelText('Временный пароль из письма'), 'TempPassw0rd');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    expect(
      await screen.findByText('Новый пароль совпадает с текущим. Придумайте другой.'),
    ).toBeInTheDocument();

    changeResponse = { status: 422, body: STAFF_LIVE.errors.changeWeak };
    await userEvent.clear(screen.getByLabelText('Новый пароль'));
    await userEvent.type(screen.getByLabelText('Новый пароль'), 'Parol124');
    await userEvent.clear(screen.getByLabelText('Повторите новый пароль'));
    await userEvent.type(screen.getByLabelText('Повторите новый пароль'), 'Parol124');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить пароль' }));
    await waitFor(() =>
      expect(
        screen.getByText('Нужны хотя бы одна латинская буква (A-Z) и одна цифра'),
      ).toBeInTheDocument(),
    );
  });
});
