/**
 * Раздел «Сотрудники» (план 2026-12-admin-users §4.3, дизайн
 * 2026-12-admin-users-design.md). Ответы API по контракту §3 (`staff-mock.ts`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import type { AuthUser } from '@/lib/api-types';
import { makeUser, renderWithProviders } from './render';
import {
  OWNER_ID,
  installStaffMock,
  makeOtherOwner,
  makeOwner,
  makeStaff,
  staffError,
} from './staff-mock';
import type { StaffMock } from './staff-mock';

const OWNER: AuthUser = makeUser({
  id: OWNER_ID,
  role: 'SUPER_ADMIN',
  fullName: 'Анна Григорян',
  email: 'anna.grigoryan@renovateam.am',
});

function renderAs(user: AuthUser | null, route: string): ReturnType<typeof renderWithProviders> {
  return renderWithProviders(<App />, { user, route });
}

async function openList(mockStaff = [makeOwner(), makeStaff(1)]): Promise<StaffMock> {
  const mock = installStaffMock(mockStaff);
  renderAs(OWNER, '/admin/staff');
  await screen.findByRole('heading', { name: 'Сотрудники', level: 1 });
  await screen.findByText('Это вы');
  return mock;
}

/** Ответ, который приходит, только когда тест разрешит. */
function deferred(
  body: unknown,
  status = 200,
): { response: Promise<Response>; release: () => void } {
  let release: () => void = () => undefined;
  const response = new Promise<Response>((resolve) => {
    release = () =>
      resolve(
        new Response(status === 204 ? null : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );
  });
  return { response, release };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('доступ к разделу по праву (К-А.1, К-З.4)', () => {
  it.each([
    ['ADMIN', '/admin/staff'],
    ['ADMIN', '/admin/staff/new'],
    ['ADMIN', '/admin/rates'],
    ['ESTIMATOR', '/admin/staff'],
    ['ESTIMATOR', '/admin/rates'],
  ] as const)('%s на %s видит «Нет доступа» со ссылкой в очередь', async (role, route) => {
    const mock = installStaffMock();
    renderAs(makeUser({ role }), route);

    expect(await screen.findByRole('heading', { name: 'Нет доступа' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'У вашей учётной записи нет прав на этот раздел. Если он нужен для работы, обратитесь к владельцу.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К заявкам' })).toHaveAttribute('href', '/admin');
    await waitFor(() => expect(document.title).toBe('Нет доступа | RenovateAM'));
    // Данные раздела без права не запрашиваются вовсе.
    expect(mock.callsTo('GET', /^\/admin\/(staff|pricing)/)).toHaveLength(0);
  });

  it('у ADMIN и сметчика нет ссылок «Ставки» и «Сотрудники», у владельца есть', async () => {
    for (const role of ['ADMIN', 'ESTIMATOR'] as const) {
      installStaffMock();
      const view = renderAs(makeUser({ role }), '/admin/chat');
      await screen.findByRole('heading', { name: 'Лиды из чата' });
      const header = screen.getByRole('banner');
      expect(within(header).queryByRole('link', { name: 'Сотрудники' })).toBeNull();
      expect(within(header).queryByRole('link', { name: 'Ставки' })).toBeNull();
      expect(within(header).getByRole('link', { name: 'Лиды' })).toBeInTheDocument();
      view.unmount();
    }

    installStaffMock();
    renderAs(OWNER, '/admin/chat');
    await screen.findByRole('heading', { name: 'Лиды из чата' });
    const header = screen.getByRole('banner');
    const names = within(header)
      .getAllByRole('link')
      .map((link) => link.textContent);
    // Порядок дизайна §1.1: Админка, Лиды, Ставки, Сотрудники.
    expect(
      names.filter((name) => ['Админка', 'Лиды', 'Ставки', 'Сотрудники'].includes(name ?? '')),
    ).toEqual(['Админка', 'Лиды', 'Ставки', 'Сотрудники']);
  });

  it('у сотрудника в шапке нет «Кабинета», у клиента есть', async () => {
    installStaffMock();
    const view = renderAs(OWNER, '/admin/staff');
    await screen.findByText('Это вы');
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: 'Кабинет' })).toBeNull();
    // Адрес остаётся рабочим: ссылка в подвале на месте.
    expect(
      within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Кабинет' }),
    ).toBeInTheDocument();
    view.unmount();

    renderAs(makeUser({ role: 'CLIENT' }), '/');
    expect(
      await within(screen.getByRole('banner')).findByRole('link', { name: 'Кабинет' }),
    ).toBeInTheDocument();
  });

  it('владельца раздел пускает', async () => {
    await openList();
    expect(screen.getByRole('link', { name: 'Добавить сотрудника' })).toHaveAttribute(
      'href',
      '/admin/staff/new',
    );
  });
});

describe('список сотрудников (К-А.4)', () => {
  it('загрузка, ошибка с «Повторить», затем список', async () => {
    const mock = installStaffMock([makeOwner(), makeStaff(1)]);
    const pending = deferred({}, 500);
    mock.override = (call) =>
      call.method === 'GET' && call.path === '/admin/staff' ? pending.response : null;
    renderAs(OWNER, '/admin/staff');

    expect(await screen.findByText('Загрузка...')).toBeInTheDocument();
    await act(async () => pending.release());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Внутренняя ошибка сервера. Мы уже знаем о ней, попробуйте позже.',
    );

    mock.override = null;
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Сотрудник 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
  });

  it('только вы: строка с «Это вы» без кнопок и пустое состояние', async () => {
    await openList([makeOwner()]);
    const table = screen.getByTestId('staff-table');
    expect(within(table).getByText('Это вы')).toBeInTheDocument();
    expect(within(table).queryByRole('button')).toBeNull();
    expect(screen.getByText('Других сотрудников пока нет.')).toBeInTheDocument();
    expect(
      screen.getByText('Добавьте администратора. Он получит письмо с временным паролем.'),
    ).toBeInTheDocument();
  });

  it('у чужой строки «Новый пароль» и «Удалить» с именем, у своей нет', async () => {
    await openList();
    const ownRow = screen.getByText('Это вы').closest('tr');
    expect(ownRow).not.toBeNull();
    expect(within(ownRow as HTMLElement).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Новый пароль: Сотрудник 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Удалить: Сотрудник 1' })).toBeInTheDocument();
    expect(screen.queryByText('Других сотрудников пока нет.')).toBeNull();
    // Имя единственная ссылка строки, телефон в читаемом виде.
    const row = screen
      .getByRole('link', { name: 'Открыть карточку сотрудника: Сотрудник 1' })
      .closest('tr') as HTMLElement;
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(within(row).getByText('+374 93 000001')).toBeInTheDocument();
  });

  it('чужой владелец: имя не ссылка, действий нет', async () => {
    await openList([makeOwner(), makeOtherOwner()]);
    const name = screen.getByText('Второй Владелец');
    expect(name.closest('a')).toBeNull();
    const row = name.closest('tr') as HTMLElement;
    expect(row.className).toContain('data-row-static');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(within(row).getByText('Супер-админ')).toBeInTheDocument();
  });

  it('статусы пароля берутся из ответа сервера, а не из часов браузера', async () => {
    // Неделя вперёд: срок 6 декабря давно прошёл бы по часам браузера.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T12:00:00.000Z'));
    await openList([
      makeOwner(),
      makeStaff(1),
      makeStaff(2, { passwordState: 'EXPIRED', tempPasswordExpired: true }),
      makeStaff(3, { passwordState: 'ACTIVE', mustChangePassword: false, passwordEmailSent: null }),
    ]);
    const rowOf = (name: string): HTMLElement =>
      screen.getByText(name).closest('tr') as HTMLElement;
    expect(within(rowOf('Сотрудник 1')).getByText('Ждёт смены пароля')).toBeInTheDocument();
    expect(within(rowOf('Сотрудник 1')).getByText(/^Пароль действует до /)).toBeInTheDocument();
    expect(within(rowOf('Сотрудник 2')).getByText('Срок пароля истёк')).toBeInTheDocument();
    expect(within(rowOf('Сотрудник 2')).getByText('Отправьте новый пароль')).toBeInTheDocument();
    expect(within(rowOf('Сотрудник 3')).getByText('Активен')).toBeInTheDocument();
  });

  it('до 1280 px карточки, от 1280 px таблица', async () => {
    const width = { value: 1279 };
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: /max-width:\s*([\d.]+)px/.test(query)
            ? width.value <= Number(/max-width:\s*([\d.]+)px/.exec(query)?.[1])
            : false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    installStaffMock([makeOwner(), makeStaff(1)]);
    const view = renderAs(OWNER, '/admin/staff');
    expect(await screen.findByTestId('staff-cards')).toBeInTheDocument();
    expect(screen.queryByTestId('staff-table')).toBeNull();
    view.unmount();

    width.value = 1280;
    installStaffMock([makeOwner(), makeStaff(1)]);
    renderAs(OWNER, '/admin/staff');
    expect(await screen.findByTestId('staff-table')).toBeInTheDocument();
    expect(screen.queryByTestId('staff-cards')).toBeNull();
  });
});

describe('форма создания (К-А.5-К-А.12)', () => {
  async function openNew(roles?: Parameters<typeof installStaffMock>[1]): Promise<StaffMock> {
    const mock = installStaffMock([makeOwner()], roles);
    renderAs(OWNER, '/admin/staff/new');
    await screen.findByRole('heading', { name: 'Новый сотрудник' });
    await screen.findByLabelText('Имя и фамилия');
    return mock;
  }

  it('роль при одном варианте: текст «Администратор» без поля, пароля в форме нет', async () => {
    await openNew();
    expect(screen.getByText('Администратор')).toBeInTheDocument();
    expect(screen.getByText('Других ролей пока нет.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    // Владелец вводит чужие данные: браузер не подставляет его собственные.
    for (const label of ['Имя и фамилия', 'Почта', 'Телефон']) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveAttribute('autocomplete', 'off');
      expect(['email', 'phone', 'name', 'tel']).not.toContain(input.getAttribute('name'));
    }
  });

  it('несколько ролей из ответа сервера: список без предвыбора (К-Д.2)', async () => {
    const mock = await openNew({ assignableRoles: ['ADMIN', 'ESTIMATOR'] });
    const select = screen.getByRole('combobox', { name: 'Роль' });
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Выберите роль', 'Администратор', 'Сметчик']);
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '091 123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText('Выберите роль', { selector: '.field-error' }),
    ).toBeInTheDocument();
    expect(mock.callsTo('POST', /^\/admin\/staff$/)).toHaveLength(0);

    await userEvent.selectOptions(select, 'ESTIMATOR');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(mock.callsTo('POST', /^\/admin\/staff$/)).toHaveLength(1));
    expect(mock.callsTo('POST', /^\/admin\/staff$/)[0]?.body).toMatchObject({ role: 'ESTIMATOR' });
  });

  it('все ошибки сразу у полей, фокус на первом, введённое сохраняется', async () => {
    const mock = await openNew();
    await userEvent.type(screen.getByLabelText('Почта'), 'не почта');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));

    expect(await screen.findByText('Укажите ФИО')).toBeInTheDocument();
    expect(screen.getByText('Некорректный e-mail')).toBeInTheDocument();
    expect(screen.getByText('Укажите телефон')).toBeInTheDocument();
    expect(screen.getByLabelText('Имя и фамилия')).toHaveFocus();
    expect(screen.getByLabelText('Почта')).toHaveValue('не почта');
    expect(mock.callsTo('POST', /^\/admin\/staff$/)).toHaveLength(0);
  });

  it('успех: телефон приведён, тост, новая строка в списке', async () => {
    const mock = await openNew();
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), '  Нарек Акопян ');
    await userEvent.type(screen.getByLabelText('Почта'), 'Narek@Example.am');
    const phone = screen.getByLabelText('Телефон');
    await userEvent.type(phone, '091 12-34-56');
    await userEvent.tab();
    // На blur поле показывает, что сохранится.
    expect(phone).toHaveValue('+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));

    expect(
      await screen.findByText(
        'Сотрудник добавлен: Нарек Акопян. Письмо с временным паролем отправлено на narek@example.am.',
      ),
    ).toBeInTheDocument();
    expect(mock.callsTo('POST', /^\/admin\/staff$/)[0]?.body).toEqual({
      fullName: 'Нарек Акопян',
      email: 'Narek@Example.am',
      phone: '+37491123456',
      role: 'ADMIN',
    });
    expect(
      await screen.findByRole('heading', { name: 'Сотрудники', level: 1 }),
    ).toBeInTheDocument();
    const row = (await screen.findByText('Нарек Акопян')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Ждёт смены пароля')).toBeInTheDocument();
  });

  it('двойной клик «Создать» отправляет ровно один запрос', async () => {
    const mock = await openNew();
    const pending = deferred({});
    mock.override = (call) => (call.method === 'POST' ? pending.response : null);
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    const create = screen.getByRole('button', { name: 'Создать' });
    act(() => {
      create.click();
      create.click();
    });
    await waitFor(() => expect(mock.callsTo('POST', /^\/admin\/staff$/)).toHaveLength(1));
    expect(await screen.findByRole('button', { name: 'Создаём...' })).toBeDisabled();
    // Ещё немного подождать: второй запрос не должен догнать первый.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.callsTo('POST', /^\/admin\/staff$/)).toHaveLength(1);
  });

  it('409 почты и телефона подсвечивает оба поля, фокус на почте', async () => {
    const mock = await openNew();
    mock.override = (call) =>
      call.method === 'POST'
        ? staffError(409, 'EMAIL_ALREADY_REGISTERED', [
            { field: 'email', code: 'TAKEN' },
            { field: 'phone', code: 'TAKEN' },
          ])
        : null;
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'taken@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));

    expect(
      await screen.findByText('Этот адрес уже занят другой учётной записью.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Этот телефон уже указан у другого сотрудника.')).toBeInTheDocument();
    expect(screen.getByLabelText('Почта')).toHaveFocus();
    expect(screen.getByLabelText('Почта')).toHaveValue('taken@example.am');
  });

  it('409 только телефона и 422 по полю ложатся на свои поля', async () => {
    const mock = await openNew();
    mock.override = (call) =>
      call.method === 'POST'
        ? staffError(409, 'PHONE_ALREADY_USED', [{ field: 'phone', code: 'TAKEN' }])
        : null;
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText('Этот телефон уже указан у другого сотрудника.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Телефон')).toHaveFocus();

    mock.override = (call) =>
      call.method === 'POST'
        ? staffError(422, 'VALIDATION_FAILED', [{ field: 'fullName', code: 'PATTERN' }])
        : null;
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText('Только буквы, пробел, дефис, апостроф и точка, в начале буква'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Имя и фамилия')).toHaveFocus();
  });

  it('ответ потерян, повтор получил 409: подсказка проверить список (К-А.12)', async () => {
    const mock = await openNew();
    let attempt = 0;
    mock.override = (call) => {
      if (call.method !== 'POST') return null;
      attempt += 1;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return staffError(409, 'EMAIL_ALREADY_REGISTERED', [{ field: 'email', code: 'TAKEN' }]);
    };
    await userEvent.type(screen.getByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText('Нет связи с сервером. Проверьте подключение и повторите.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(
      await screen.findByText(/Возможно, сотрудник уже создан прошлой попыткой/),
    ).toBeInTheDocument();
  });
});

describe('письмо с паролем не принято (К-А.13 в редакции §0)', () => {
  it('после создания: блок над списком, «Отправить заново» выпускает новый пароль', async () => {
    const mock = installStaffMock([makeOwner()]);
    mock.mailAccepted = false;
    renderAs(OWNER, '/admin/staff/new');
    await userEvent.type(await screen.findByLabelText('Имя и фамилия'), 'Нарек Акопян');
    await userEvent.type(screen.getByLabelText('Почта'), 'narek@example.am');
    await userEvent.type(screen.getByLabelText('Телефон'), '+37491123456');
    await userEvent.click(screen.getByRole('button', { name: 'Создать' }));

    const block = await screen.findByTestId('mail-failed');
    expect(within(block).getByText('Письмо с паролем не отправлено')).toHaveFocus();
    expect(block).toHaveTextContent(
      'Учётная запись создана: Нарек Акопян. Почтовый сервис не принял письмо на narek@example.am, пароль никуда не ушёл.',
    );
    const row = screen
      .getByText('Нарек Акопян', { selector: 'a span' })
      .closest('tr') as HTMLElement;
    expect(within(row).getByText('Письмо не отправлено')).toBeInTheDocument();

    // Снова отказ: блок остаётся с подсказкой и ссылкой на карточку.
    await userEvent.click(within(block).getByRole('button', { name: 'Отправить заново' }));
    expect(
      await within(screen.getByTestId('mail-failed')).findByText(/Снова не удалось/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Изменить почту' })).toBeInTheDocument();

    mock.mailAccepted = true;
    await userEvent.click(screen.getByRole('button', { name: 'Отправить заново' }));
    expect(
      await screen.findByText('Новый пароль отправлен на narek@example.am.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('mail-failed')).toBeNull());
    expect(mock.callsTo('POST', /temporary-password$/)).toHaveLength(2);
  });

  it('после перезагрузки статус и блок берутся из ответа сервера', async () => {
    await openList([makeOwner(), makeStaff(1, { passwordEmailSent: false })]);
    const row = screen
      .getByText('Сотрудник 1', { selector: 'a span' })
      .closest('tr') as HTMLElement;
    expect(within(row).getByText('Письмо не отправлено')).toBeInTheDocument();
    const block = screen.getByTestId('mail-failed');
    expect(block).toHaveTextContent('Сотрудник 1: почтовый сервис не принял последнее письмо');
    expect(within(block).getByRole('button', { name: 'Отправить заново' })).toBeInTheDocument();

    await userEvent.click(within(block).getByRole('button', { name: 'Закрыть' }));
    expect(screen.queryByTestId('mail-failed')).toBeNull();
    // Статус строки остаётся: исход письма хранит сервер.
    expect(within(row).getByText('Письмо не отправлено')).toBeInTheDocument();
  });

  it('карточка по прямой ссылке тоже показывает блок с повторной отправкой', async () => {
    const member = makeStaff(1, { passwordEmailSent: false });
    installStaffMock([makeOwner(), member]);
    renderAs(OWNER, `/admin/staff/${member.id}`);
    const block = await screen.findByTestId('mail-failed');
    expect(within(block).getByRole('button', { name: 'Отправить заново' })).toBeInTheDocument();
    expect(within(block).queryByRole('link', { name: 'Изменить почту' })).toBeNull();
  });
});

describe('новый пароль (К-В.1, К-В.5)', () => {
  it('диалог называет человека и адрес, фокус на «Отмена», итог тостом', async () => {
    const mock = await openList();
    await userEvent.click(screen.getByRole('button', { name: 'Новый пароль: Сотрудник 1' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Отправить новый пароль?' });
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus();
    expect(dialog).toHaveTextContent('Сотрудник 1');
    expect(dialog).toHaveTextContent(
      'Прежний пароль и все открытые сессии сотрудника перестанут работать сразу.',
    );
    expect(dialog).toHaveTextContent(
      'Новый временный пароль уйдёт письмом на staff1@renovateam.am. Он действует 72 часа',
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Отправить' }));
    expect(
      await screen.findByText('Новый пароль отправлен на staff1@renovateam.am.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mock.callsTo('POST', /temporary-password$/)).toHaveLength(1);
  });

  it('двойное нажатие «Отправить» даёт один запрос', async () => {
    const mock = await openList();
    const pending = deferred({});
    mock.override = (call) => (call.path.endsWith('/temporary-password') ? pending.response : null);
    await userEvent.click(screen.getByRole('button', { name: 'Новый пароль: Сотрудник 1' }));
    const dialog = await screen.findByRole('alertdialog');
    const send = within(dialog).getByRole('button', { name: 'Отправить' });
    act(() => {
      send.click();
      send.click();
    });
    await waitFor(() => expect(mock.callsTo('POST', /temporary-password$/)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.callsTo('POST', /temporary-password$/)).toHaveLength(1);
  });

  it('ошибка сети остаётся в диалоге, кнопки снова активны', async () => {
    const mock = await openList();
    mock.override = (call) =>
      call.path.endsWith('/temporary-password') ? staffError(429, 'RATE_LIMITED') : null;
    await userEvent.click(screen.getByRole('button', { name: 'Новый пароль: Сотрудник 1' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отправить' }));
    expect(
      await within(dialog).findByText('Слишком много запросов. Подождите минуту.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Отправить' })).toBeEnabled();
  });
});

describe('удаление (К-Е.1, К-Е.10)', () => {
  it('Escape закрывает диалог без запроса; подтверждение удаляет строку', async () => {
    const mock = await openList();
    await userEvent.click(screen.getByRole('button', { name: 'Удалить: Сотрудник 1' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Удалить сотрудника?' });
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus();
    expect(dialog).toHaveTextContent('staff1@renovateam.am');
    expect(dialog).toHaveTextContent('Вход и открытые сессии сотрудника закроются сразу.');
    // Escape в браузере приходит событием `cancel` у `<dialog>` (jsdom его не шлёт).
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mock.callsTo('DELETE', /^\/admin\/staff\//)).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Удалить: Сотрудник 1' }));
    dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }));
    expect(await screen.findByText('Сотрудник удалён: Сотрудник 1.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('link', { name: /Сотрудник 1$/ })).toBeNull());
    expect(mock.callsTo('DELETE', /^\/admin\/staff\//)).toHaveLength(1);
  });

  it('двойное нажатие «Удалить» даёт один запрос', async () => {
    const mock = await openList();
    const pending = deferred(null, 204);
    mock.override = (call) => (call.method === 'DELETE' ? pending.response : null);
    await userEvent.click(screen.getByRole('button', { name: 'Удалить: Сотрудник 1' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Удалить' });
    act(() => {
      confirm.click();
      confirm.click();
    });
    await waitFor(() => expect(mock.callsTo('DELETE', /^\/admin\/staff\//)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.callsTo('DELETE', /^\/admin\/staff\//)).toHaveLength(1);
  });

  it('404 «уже удалён»: диалог закрыт, тост, список перечитан', async () => {
    const mock = await openList();
    await userEvent.click(screen.getByRole('button', { name: 'Удалить: Сотрудник 1' }));
    const dialog = await screen.findByRole('alertdialog');
    // Пока диалог был открыт, его удалили в другой вкладке.
    mock.staff = mock.staff.filter((member) => member.isSelf);
    const before = mock.callsTo('GET', /^\/admin\/staff$/).length;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }));

    expect(
      await screen.findByText('Этого сотрудника уже нет: список обновлён.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() =>
      expect(mock.callsTo('GET', /^\/admin\/staff$/).length).toBeGreaterThan(before),
    );
    await waitFor(() => expect(screen.queryByText('Сотрудник 1')).toBeNull());
  });
});

describe('карточка сотрудника', () => {
  it('открывается по прямой ссылке сама, сохраняет только изменённое', async () => {
    const member = makeStaff(1);
    const mock = installStaffMock([makeOwner(), member]);
    renderAs(OWNER, `/admin/staff/${member.id}`);

    expect(await screen.findByRole('heading', { name: 'Сотрудник 1' })).toBeInTheDocument();
    expect(mock.callsTo('GET', new RegExp(`^/admin/staff/${member.id}$`))).toHaveLength(1);
    expect(screen.getByText(/Сотрудник ещё не сменил временный пароль/)).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(save).toBeDisabled();

    const name = screen.getByLabelText('Имя и фамилия');
    await userEvent.clear(name);
    await userEvent.type(name, 'Сотрудник Первый');
    expect(save).toBeEnabled();
    await userEvent.click(save);

    expect(await screen.findByText('Изменения сохранены.')).toBeInTheDocument();
    expect(mock.callsTo('PATCH', /^\/admin\/staff\/[^/]+$/)[0]?.body).toEqual({
      fullName: 'Сотрудник Первый',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled());
  });

  it('смена почты: предупреждение до сохранения', async () => {
    const member = makeStaff(1);
    installStaffMock([makeOwner(), member]);
    renderAs(OWNER, `/admin/staff/${member.id}`);
    const email = await screen.findByLabelText('Почта');
    expect(screen.queryByText(/войдёт только по новому адресу/)).toBeNull();
    await userEvent.clear(email);
    await userEvent.type(email, 'new@renovateam.am');
    expect(screen.getByText(/войдёт только по новому адресу/)).toBeInTheDocument();
  });

  it('своя карточка: почта и роль текстом, без блока «Доступ»', async () => {
    installStaffMock([makeOwner()]);
    renderAs(OWNER, `/admin/staff/${OWNER_ID}`);
    expect(await screen.findByRole('heading', { name: 'Анна Григорян' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Почта')).toBeNull();
    expect(
      screen.getByText('Свою почту здесь изменить нельзя: по ней восстанавливается пароль.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Супер-админ')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Удалить сотрудника' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отправить новый пароль' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сменить роль' })).toBeNull();
  });

  it('удалённый или чужой id: «Сотрудник не найден»', async () => {
    installStaffMock([makeOwner()]);
    renderAs(OWNER, '/admin/staff/22222222-2222-4222-8222-000000000404');
    expect(await screen.findByRole('heading', { name: 'Сотрудник не найден' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К списку сотрудников' })).toBeInTheDocument();
  });

  it('роль: при одном варианте без «Сменить роль»; второй вариант появляется из ответа', async () => {
    const admin = makeStaff(1);
    installStaffMock([makeOwner(), admin]);
    const view = renderAs(OWNER, `/admin/staff/${admin.id}`);
    await screen.findByRole('heading', { name: 'Сотрудник 1' });
    expect(screen.getByText('Администратор')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сменить роль' })).toBeNull();
    view.unmount();

    const estimator = makeStaff(2, { role: 'ESTIMATOR' });
    const mock = installStaffMock([makeOwner(), estimator], {
      assignableRoles: ['ADMIN', 'ESTIMATOR'],
    });
    renderAs(OWNER, `/admin/staff/${estimator.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Сменить роль' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Сменить роль?' });
    expect(dialog).toHaveTextContent('Сейчас: Сметчик');
    expect(within(dialog).getByRole('combobox', { name: 'Новая роль' })).toHaveValue('ADMIN');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Сменить роль' }));
    expect(
      await screen.findByText('Роль изменена: Сотрудник 2, Администратор.'),
    ).toBeInTheDocument();
    expect(mock.callsTo('PATCH', /\/role$/)[0]?.body).toEqual({ role: 'ADMIN' });
  });
});
