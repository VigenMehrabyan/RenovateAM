import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import { NARROW_QUERY } from '@/features/admin-bulk/use-media-query';
import { parseTypedCount } from '@/features/admin-bulk/typed-count';
import { apiError, installAdminMock, makeRequest } from './admin-mock';
import type { AdminMock, MockRequest } from './admin-mock';
import { ROLE_PERMISSIONS, makeUser, renderWithProviders } from './render';

/**
 * Очередь заявок: клик по строке, вкладки, выбор, массовые операции
 * (план 2026-12-admin-archive-delete, §4.3; указания дизайнера §1-§2).
 * Сервер подменён моком по контракту §3 (`admin-mock.ts`).
 */
const ADMIN = makeUser({ role: 'ADMIN' });
const ESTIMATOR = makeUser({ role: 'ESTIMATOR' });

function seed(
  count: number,
  make: (index: number) => Partial<MockRequest> = () => ({}),
): MockRequest[] {
  return Array.from({ length: count }, (_, index) => makeRequest(index + 1, make(index + 1)));
}

let mock: AdminMock;

beforeEach(() => {
  window.sessionStorage.clear();
});

async function openQueue(user = ADMIN, route = '/admin'): Promise<void> {
  renderWithProviders(<App />, { route, user });
  await screen.findByRole('heading', { name: 'Очередь заявок' });
  await screen.findByText(/Всего заявок:/);
}

function rowOf(number: number): HTMLElement {
  const link = screen.getByRole('link', { name: `Открыть заявку № ${number}` });
  const row = link.closest('tr, li');
  if (!row) throw new Error(`нет строки заявки № ${number}`);
  return row as HTMLElement;
}

async function expectCardOpened(number: number): Promise<void> {
  expect(
    await screen.findByRole('heading', { name: `Заявка № ${number}` }, { timeout: 3000 }),
  ).toBeInTheDocument();
}

describe('П1: клик по всей строке', () => {
  beforeEach(() => {
    mock = installAdminMock(seed(3));
  });

  it('клик по ячейке телефона открывает заявку', async () => {
    await openQueue();
    const row = rowOf(103);
    await userEvent.click(within(row).getByText('+37491000103'));
    await expectCardOpened(103);
  });

  it('клик по ячейке даты открывает заявку', async () => {
    await openQueue();
    const row = rowOf(102);
    const cells = row.querySelectorAll('td');
    await userEvent.click(cells[cells.length - 1] as HTMLElement);
    await expectCardOpened(102);
  });

  it('клик по чекбоксу строки заявку не открывает, а выбирает', async () => {
    await openQueue();
    const checkbox = screen.getByRole('checkbox', { name: 'Выбрать заявку № 101' });
    await userEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(screen.getByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Заявка № 101' })).toBeNull();
    // Площадь касания 44 × 44 вокруг флажка тоже не открывает заявку.
    await userEvent.click(checkbox.closest('label') as HTMLElement);
    expect(screen.queryByRole('heading', { name: 'Заявка № 101' })).toBeNull();
  });

  it('выделенный в строке текст не открывает заявку', async () => {
    await openQueue();
    const phone = within(rowOf(103)).getByText('+37491000103');
    const range = document.createRange();
    range.selectNodeContents(phone);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.click(phone);
    // Переход размонтировал бы очередь сразу, не дожидаясь ответа карточки.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(mock.calls.some((call) => /\/admin\/requests\/[0-9a-f-]{36}$/.test(call.path))).toBe(
      false,
    );
    selection?.removeAllRanges();

    // Контроль: без выделения тот же клик открывает заявку.
    fireEvent.click(phone);
    await expectCardOpened(103);
  });

  it('сдвиг указателя больше 5 px между нажатием и отпусканием заявку не открывает', async () => {
    await openQueue();
    const cell = within(rowOf(103)).getByText('+37491000103');
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 });
    fireEvent.click(cell, { clientX: 16, clientY: 10 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();

    // В пределах допуска (дрожание руки) клик остаётся кликом.
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 });
    fireEvent.click(cell, { clientX: 13, clientY: 14 });
    await expectCardOpened(103);
  });

  it('Ctrl-клик и средняя кнопка открывают заявку в новой вкладке', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    await openQueue();
    const cell = within(rowOf(103)).getByText('+37491000103');
    fireEvent.click(cell, { ctrlKey: true });
    fireEvent(cell, new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { name: 'Очередь заявок' })).toBeInTheDocument();
    expect(open).toHaveBeenCalledWith(
      `/admin/requests/${mock.requests[2]?.id}`,
      '_blank',
      'noopener',
    );
    expect(screen.queryByRole('heading', { name: 'Заявка № 103' })).toBeNull();
  });

  it('в строке одна ссылка: номер, со своим доступным именем', async () => {
    await openQueue();
    const row = rowOf(101);
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(row).not.toHaveAttribute('tabindex');
  });
});

describe('вкладки «Активные» и «Архив»', () => {
  beforeEach(() => {
    mock = installAdminMock(
      seed(4, (index) =>
        index > 2
          ? {
              archivedAt: '2026-12-02T10:05:00.000Z',
              archivedBy: { id: 'a1', fullName: 'Анна Админова' },
            }
          : {},
      ),
    );
  });

  it('вкладка из адреса переживает перезагрузку и запрашивает архив', async () => {
    await openQueue(ADMIN, '/admin?tab=archive');
    const nav = screen.getByRole('navigation', { name: 'Заявки' });
    expect(within(nav).getByRole('link', { name: /Архив/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: /Активные/ })).not.toHaveAttribute('aria-current');
    // Числа во вкладках: вся вкладка без фильтров.
    expect(within(nav).getByRole('link', { name: /Активные/ })).toHaveTextContent('2');
    expect(within(nav).getByRole('link', { name: /Архив/ })).toHaveTextContent('2');
    expect(mock.calls.some((call) => call.path.includes('archived=true'))).toBe(true);
    // Колонка «В архиве» с автором.
    expect(screen.getByRole('columnheader', { name: 'В архиве' })).toBeInTheDocument();
    expect(within(rowOf(104)).getByText('Анна Админова')).toBeInTheDocument();
    // На архиве «Вернуть», а не «В архив».
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 104' }));
    const bar = screen.getByRole('toolbar', { name: 'Действия с выбранными' });
    expect(within(bar).getByRole('button', { name: 'Вернуть' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'В архив' })).toBeNull();
  });

  it('смена вкладки снимает выбор и ведёт на страницу 1', async () => {
    mock = installAdminMock(seed(25));
    await openQueue();
    await userEvent.click(screen.getByRole('button', { name: 'Следующая' }));
    expect(await screen.findByText('Страница 2')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать заявку № 105' }));
    expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: /Архив/ }));
    expect(await screen.findByText('Архив пуст.')).toBeInTheDocument();
    expect(screen.queryByText('Выбрано: 1')).toBeNull();
    const last = mock.calls.filter((call) => call.path.startsWith('/admin/requests?')).at(-1);
    expect(last?.path).toContain('archived=true');
    expect(last?.path).toContain('page=1');

    await userEvent.click(screen.getByRole('link', { name: /Активные/ }));
    expect(await screen.findByText('Страница 1')).toBeInTheDocument();
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('пустые состояния различаются', async () => {
    mock = installAdminMock([]);
    await openQueue();
    expect(screen.getByText('Активных заявок нет.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Статус'), 'ACCEPTED');
    expect(await screen.findByText('По фильтру ничего не найдено.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }));
    expect(await screen.findByText('Активных заявок нет.')).toBeInTheDocument();
  });
});

describe('права: по списку из /auth/me, а не по роли', () => {
  beforeEach(() => {
    mock = installAdminMock(seed(3));
  });

  it('сметчик: нет вкладки «Архив», чекбоксов и панели, строка кликается', async () => {
    await openQueue(ESTIMATOR, '/admin?tab=archive');
    expect(screen.queryByRole('navigation', { name: 'Заявки' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('toolbar')).toBeNull();
    // Без права архив не запрашивается, даже если в адресе вкладка архива.
    expect(mock.calls.some((call) => call.path.includes('archived='))).toBe(false);
    await userEvent.click(within(rowOf(101)).getByText('Клиент 101'));
    await expectCardOpened(101);
  });

  it('роль ADMIN без прав архива не видит ни вкладок, ни чекбоксов', async () => {
    await openQueue(makeUser({ role: 'ADMIN', permissions: ROLE_PERMISSIONS.ESTIMATOR }));
    expect(screen.queryByRole('navigation', { name: 'Заявки' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('роль ESTIMATOR с правами архива видит вкладки и выбор', async () => {
    await openQueue(makeUser({ role: 'ESTIMATOR', permissions: ROLE_PERMISSIONS.ADMIN }));
    expect(screen.getByRole('navigation', { name: 'Заявки' })).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
  });

  it('только право на удаление: на «Активных» одна кнопка «Удалить навсегда»', async () => {
    await openQueue(
      makeUser({
        role: 'ADMIN',
        permissions: [...ROLE_PERMISSIONS.ESTIMATOR, 'requests.archive.view', 'requests.delete'],
      }),
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 101' }));
    const bar = screen.getByRole('toolbar', { name: 'Действия с выбранными' });
    expect(within(bar).getByRole('button', { name: 'Удалить навсегда' })).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'В архив' })).toBeNull();
  });
});

describe('выбор страницы и всех по фильтру', () => {
  it('чекбокс шапки: частично, вся страница, баннер и отправка фильтра, а не списка', async () => {
    mock = installAdminMock(seed(25));
    await openQueue();
    const header = screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' });

    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 125' }));
    expect((header as HTMLInputElement).indeterminate).toBe(true);
    expect(header).not.toBeChecked();

    await userEvent.click(header);
    expect(header).toBeChecked();
    expect((header as HTMLInputElement).indeterminate).toBe(false);
    expect(screen.getByText('Выбрано: 20')).toBeInTheDocument();
    expect(screen.getByText('Выбраны все 20 на этой странице.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Выбрать все 25 по фильтрам' }));
    expect(screen.getByText('Выбрано по фильтрам: 25')).toBeInTheDocument();
    expect(screen.getByText('Выбраны все заявки по текущим фильтрам: 25.')).toBeInTheDocument();

    // Режим «все по фильтру» переживает смену страницы.
    await userEvent.click(screen.getByRole('button', { name: 'Следующая' }));
    expect(await screen.findByText('Страница 2')).toBeInTheDocument();
    expect(screen.getByText('Выбрано по фильтрам: 25')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'В архив' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Отправить в архив заявки: 25?' }),
    ).toBeInTheDocument();
    expect(await within(dialog).findByText(/Незакрытых среди них: 25\./)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'В архив' }));

    await waitFor(() => expect(mock.bulkCalls('archive')).toHaveLength(1));
    expect(mock.bulkCalls('archive')[0]?.body).toEqual({
      filter: { archived: false },
      expectedTotal: 25,
    });
    expect(await screen.findByText('Отправлено в архив: 25.')).toBeInTheDocument();
  });

  it('снятие одной строки в режиме «все по фильтру» возвращает обычный выбор', async () => {
    mock = installAdminMock(seed(25));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Выбрать все 25 по фильтрам' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 125' }));
    expect(screen.getByText('Выбрано: 19')).toBeInTheDocument();
    expect(screen.queryByText(/по текущим фильтрам/)).toBeNull();
  });

  it('при числе по фильтру больше 500 «выбрать все» не предлагается', async () => {
    mock = installAdminMock(seed(501));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    expect(
      screen.getByText(/По фильтрам найдено 501, за один раз можно 500: сузьте фильтры\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Выбрать все 501/ })).toBeNull();
  });
});

describe('диалог удаления', () => {
  it('строится по предпросмотру: разбивка по статусам и номера со сметой или решением', async () => {
    mock = installAdminMock(
      seed(4, (index) =>
        index === 4
          ? { status: 'QUOTE_READY', hasQuote: true }
          : index === 3
            ? { status: 'ACCEPTED', hasQuote: true, hasDecision: true }
            : { status: 'NEW' },
      ),
    );
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Удалить 4 заявки навсегда?' }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Это нельзя отменить: будут удалены также файлы, сметы и переписка.',
      ),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText('Со сметой или решением клиента: 2'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('№ 104, № 103')).toBeInTheDocument();
    const breakdown = within(dialog).getByText('По статусам').nextElementSibling as HTMLElement;
    const rows = within(breakdown)
      .getAllByRole('definition')
      .map((node) => node.parentElement);
    expect(rows.map((row) => row?.textContent)).toEqual(['Смета готова1', 'Принята1', 'Новая2']);
    // Фокус на «Отмена»: действие необратимо.
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus();
    expect(mock.calls.some((call) => call.path.endsWith('/bulk/preview'))).toBe(true);
  });

  it('при 5 заявках подтверждение активно сразу', async () => {
    mock = installAdminMock(seed(5));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('По статусам');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeEnabled();
  });

  it('при 6 заявках подтверждение только после ввода числа 6', async () => {
    mock = installAdminMock(seed(6));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('По статусам');
    const confirm = within(dialog).getByRole('button', { name: 'Удалить навсегда' });
    const field = within(dialog).getByLabelText(
      'Чтобы подтвердить, введите число удаляемых заявок: 6',
    );
    // Поле есть, но фокус при открытии на «Отмена»: действие необратимо.
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus();
    expect(field).not.toHaveFocus();
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText('Введите 6, чтобы включить кнопку.')).toBeInTheDocument();

    await userEvent.type(field, '5');
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText('Число не совпадает.')).toBeInTheDocument();

    await userEvent.clear(field);
    await userEvent.type(field, '6');
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(mock.bulkCalls('delete')).toHaveLength(1));
    expect((mock.bulkCalls('delete')[0]?.body as { ids: string[] }).ids).toHaveLength(6);
  });

  it('в режиме «все по фильтру» число вводится всегда', async () => {
    mock = installAdminMock(seed(21));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Выбрать все 21 по фильтрам' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      await within(dialog).findByLabelText('Чтобы подтвердить, введите число удаляемых заявок: 21'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeDisabled();
    await within(dialog).findByText('По статусам');
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toHaveFocus();
  });

  it('режим «все по фильтру» требует ввода числа, даже если состав сжался до 4', async () => {
    mock = installAdminMock(seed(21));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Выбрать все 21 по фильтрам' }));
    // Пока админ выбирал, другой удалил 17 заявок.
    mock.requests = mock.requests.slice(0, 4);
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      await within(dialog).findByText(
        'Пока вы подтверждали, по фильтрам стало 4 вместо 21. Проверьте и подтвердите заново.',
      ),
    ).toBeInTheDocument();
    const field = within(dialog).getByLabelText(
      'Чтобы подтвердить, введите число удаляемых заявок: 4',
    );
    expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeDisabled();
    await userEvent.type(field, '4');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));
    await waitFor(() => expect(mock.bulkCalls('delete')).toHaveLength(1));
    expect(mock.bulkCalls('delete')[0]?.body).toEqual({
      filter: { archived: false },
      expectedTotal: 4,
    });
  });

  it('двойной клик по подтверждению отправляет ровно один запрос', async () => {
    mock = installAdminMock(seed(2));
    let release: () => void = () => undefined;
    mock.override = (call) =>
      call.path.endsWith('/delete')
        ? new Promise<Response>((resolve) => {
            release = () =>
              resolve(
                new Response(
                  JSON.stringify({ action: 'DELETE', done: 0, skipped: 0, failed: 0, items: [] }),
                  { status: 200 },
                ),
              );
          })
        : null;
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 101' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('По статусам');
    const confirm = within(dialog).getByRole('button', { name: 'Удалить навсегда' });
    // Два нажатия до перерисовки: `disabled` ещё не появился, держит замок.
    act(() => {
      confirm.click();
      confirm.click();
    });
    fireEvent.click(confirm);
    await userEvent.dblClick(confirm);
    expect(mock.bulkCalls('delete')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Удаляем...' })).toBeDisabled();
    await act(async () => release());
  });

  it('409 SELECTION_CHANGED: новое число из ответа и подтверждение заново', async () => {
    mock = installAdminMock(seed(21));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Выбрать все 21 по фильтрам' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    const field = await within(dialog).findByLabelText(/введите число удаляемых заявок: 21/);

    // Пока админ вводил число, появилась ещё одна заявка.
    mock.requests.push(makeRequest(30));
    mock.override = (call) =>
      call.path.endsWith('/delete') && mock.bulkCalls('delete').length === 1
        ? apiError(409, 'SELECTION_CHANGED', [{ field: 'total', code: 'MISMATCH', value: 22 }])
        : null;
    await userEvent.type(field, '21');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));

    expect(
      await within(dialog).findByText(
        'Пока вы подтверждали, по фильтрам стало 22 вместо 21. Проверьте и подтвердите заново.',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('heading', { name: 'Удалить 22 заявки навсегда?' }),
    ).toBeInTheDocument();
    const fresh = within(dialog).getByLabelText(/введите число удаляемых заявок: 22/);
    expect(fresh).toHaveValue('');
    // После 409 фокус в поле: число нужно ввести заново.
    expect(fresh).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeDisabled();

    mock.override = null;
    await userEvent.type(fresh, '22');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));
    await waitFor(() => expect(mock.bulkCalls('delete')).toHaveLength(2));
    expect(mock.bulkCalls('delete')[1]?.body).toEqual({
      filter: { archived: false },
      expectedTotal: 22,
    });
  });

  it('«Вернуть» без диалога: двойное нажатие даёт один запрос', async () => {
    mock = installAdminMock(
      seed(2, () => ({ archivedAt: '2026-12-02T10:05:00.000Z', archivedBy: null })),
    );
    await openQueue(ADMIN, '/admin?tab=archive');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 102' }));
    const restore = screen.getByRole('button', { name: 'Вернуть' });
    act(() => {
      restore.click();
      restore.click();
    });
    expect(await screen.findByText('Возвращено: 1.')).toBeInTheDocument();
    expect(mock.bulkCalls('restore')).toHaveLength(1);
  });

  it('архив закрытых без диалога: двойное нажатие даёт один запрос', async () => {
    mock = installAdminMock(seed(2, () => ({ status: 'REJECTED' })));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 102' }));
    const archive = screen.getByRole('button', { name: 'В архив' });
    act(() => {
      archive.click();
      archive.click();
    });
    expect(await screen.findByText('Отправлено в архив: 1.')).toBeInTheDocument();
    expect(mock.bulkCalls('archive')).toHaveLength(1);
  });

  it('Escape закрывает диалог, запрос не уходит', async () => {
    mock = installAdminMock(seed(2));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 101' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mock.bulkCalls()).toHaveLength(0);
    // Выбор на месте.
    expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();
  });
});

describe('итог операции', () => {
  it('частичный успех: строка итога, неудавшиеся выбраны, причина по коду', async () => {
    mock = installAdminMock(seed(20));
    mock.override = (call) => {
      if (!call.path.endsWith('/delete')) return null;
      const ids = (call.body as { ids: string[] }).ids;
      const items = ids.map((id, index) => {
        const number = mock.requests.find((item) => item.id === id)?.number ?? null;
        // Как у живого сервера: у строки FAILED номера нет, сайт берёт его со страницы.
        if (index === 0) {
          return { id, number: null, result: 'FAILED', code: 'INTERNAL_ERROR', filesNotDeleted: 0 };
        }
        if (index === 1) {
          return { id, number, result: 'SKIPPED', code: 'NOT_FOUND', filesNotDeleted: 0 };
        }
        mock.requests = mock.requests.filter((item) => item.id !== id);
        return { id, number, result: 'DONE', code: null, filesNotDeleted: index === 2 ? 3 : 0 };
      });
      return new Response(
        JSON.stringify({ action: 'DELETE', done: 18, skipped: 1, failed: 1, items }),
        { status: 200 },
      );
    };
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все на этой странице' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(
      await within(dialog).findByLabelText(/введите число удаляемых заявок: 20/),
      '20',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));

    const summary = await screen.findByRole('heading', {
      name: 'Удалено: 18. Пропущено: 1. Не удалось: 1.',
    });
    expect(summary).toHaveFocus();
    expect(screen.getByText('№ 120: сбой на сервере, повторите.')).toBeInTheDocument();
    expect(screen.getByText('Уже удалены: № 119.')).toBeInTheDocument();
    expect(screen.getByText('Файлы № 118 не удалены из хранилища: 3 шт.')).toBeInTheDocument();

    // Неудавшаяся осталась в списке выбранной и помеченной.
    await waitFor(() => expect(screen.getByText('Выбрано: 1')).toBeInTheDocument());
    const failedRow = rowOf(120);
    expect(within(failedRow).getByRole('checkbox')).toBeChecked();
    expect(failedRow).toHaveAttribute('data-selected', 'true');
    expect(within(failedRow).getByText('Не удалось')).toBeInTheDocument();

    // «Повторить для неудавшихся» открывает тот же диалог для одной заявки.
    mock.override = null;
    await userEvent.click(screen.getByRole('button', { name: 'Повторить для неудавшихся' }));
    const again = await screen.findByRole('alertdialog');
    expect(
      within(again).getByRole('heading', { name: 'Удалить 1 заявку навсегда?' }),
    ).toBeInTheDocument();
  });

  it('полный успех: уведомление, выбор снят, фокус на заголовке', async () => {
    mock = installAdminMock(seed(3, () => ({ status: 'ACCEPTED' })));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 103' }));
    // Закрытые заявки архивируются без диалога.
    await userEvent.click(screen.getByRole('button', { name: 'В архив' }));
    expect(await screen.findByText('Отправлено в архив: 1.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Очередь заявок' })).toHaveFocus();
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Открыть заявку № 103' })).toBeNull(),
    );

    // «Отменить» в уведомлении возвращает заявку.
    await userEvent.click(screen.getByRole('button', { name: 'Отменить' }));
    await waitFor(() => expect(mock.bulkCalls('restore')).toHaveLength(1));
    expect(await screen.findByRole('link', { name: 'Открыть заявку № 103' })).toBeInTheDocument();
  });

  it('операция, опустошившая последнюю страницу, ведёт на новую последнюю', async () => {
    mock = installAdminMock(seed(21));
    await openQueue();
    await userEvent.click(screen.getByRole('button', { name: 'Следующая' }));
    expect(await screen.findByText('Страница 2')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать заявку № 101' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('По статусам');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));
    expect(await screen.findByRole('link', { name: 'Открыть заявку № 121' })).toBeInTheDocument();
    expect(screen.queryByText('Страница 2')).toBeNull();
  });

  it('отказ сети: ошибка в диалоге, выбор сохранён, список перезапрошен', async () => {
    mock = installAdminMock(seed(2));
    await openQueue();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать заявку № 101' }));
    await userEvent.click(screen.getByRole('button', { name: 'Удалить навсегда' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('По статусам');
    const before = mock.calls.filter((call) => call.path.startsWith('/admin/requests?')).length;
    mock.override = (call) =>
      call.path.endsWith('/delete') ? Promise.reject(new TypeError('net')) : null;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Удалить навсегда' }));
    expect(
      await within(dialog).findByText('Нет связи с сервером. Проверьте подключение и повторите.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Удалить навсегда' })).toBeEnabled();
    await waitFor(() =>
      expect(
        mock.calls.filter((call) => call.path.startsWith('/admin/requests?')).length,
      ).toBeGreaterThan(before),
    );
    expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();
  });
});

describe('телефон: карточки вместо таблицы', () => {
  beforeEach(() => {
    mock = installAdminMock(seed(2));
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query === NARROW_QUERY,
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
  });

  it('тап по любой части карточки открывает заявку, чекбокс нет', async () => {
    await openQueue();
    expect(screen.queryByRole('table')).toBeNull();
    const card = rowOf(102);
    expect(card.tagName).toBe('LI');

    await userEvent.click(within(card).getByRole('checkbox', { name: 'Выбрать заявку № 102' }));
    expect(screen.queryByRole('heading', { name: 'Заявка № 102' })).toBeNull();
    expect(card).toHaveAttribute('data-selected', 'true');
    // «Снять выбор» на узком экране крестиком.
    expect(screen.getByRole('button', { name: 'Снять выбор' })).toHaveAttribute(
      'title',
      'Снять выбор',
    );

    await userEvent.click(within(card).getByText('+37491000102'));
    await expectCardOpened(102);
  });
});

describe('ввод числа: любая запись цифр', () => {
  it('пробелы, разделители и цифры других письменностей', () => {
    expect(parseTypedCount('1 200')).toBe(1200);
    expect(parseTypedCount('1,200')).toBe(1200);
    expect(parseTypedCount('٢٢')).toBe(22);
    expect(parseTypedCount('２２')).toBe(22);
    expect(parseTypedCount('22a')).toBeNull();
    expect(parseTypedCount('')).toBeNull();
  });
});
