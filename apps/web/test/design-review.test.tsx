import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import { segmentedLayout } from '@/features/pricing/CalculatorForm';
import { saveEstimate } from '@/lib/estimate-storage';
import type { CalculatorValues } from '@/lib/validation';
import { makeUser, renderWithProviders } from './render';

/**
 * Правки по дизайн-ревью декабря 2026 («Сейчас так → Хочу сделать так»).
 * Номера пунктов — из того списка.
 */
const CSS = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8');
const INDEX_HTML = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

const STANDARD: CalculatorValues = {
  areaSqm: 80,
  objectType: 'APARTMENT',
  workScope: 'TURNKEY',
  finishPackage: 'STANDARD',
  condition: 'NEW_BUILDING',
  ceilingHeight: 'UP_TO_3M',
};

function storeEstimate(input: Partial<CalculatorValues> = {}): void {
  saveEstimate({
    input: { ...STANDARD, ...input },
    calculatedAt: new Date().toISOString(),
    token: 'design-review',
  });
}

/** Тело CSS-правила по точному селектору. */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`нет правила ${selector}`);
  return CSS.slice(start, CSS.indexOf('}', start));
}

beforeEach(() => {
  window.sessionStorage.clear();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
});

describe('п. 1: кнопка чата не закрывает поле, которое заполняют', () => {
  it('уходит, пока фокус в поле формы, и возвращается, когда фокус ушёл', async () => {
    renderWithProviders(<App />, { route: '/' });
    const launcher = screen.getByRole('button', { name: 'Открыть чат с помощником' });
    expect(launcher).not.toHaveAttribute('data-hidden');

    await userEvent.click(screen.getByLabelText(/Площадь/));
    expect(launcher).toHaveAttribute('data-hidden', 'true');

    act(() => launcher.focus());
    await waitFor(() => expect(launcher).not.toHaveAttribute('data-hidden'));
  });

  it('на телефоне уходит, пока листают вниз, и возвращается при прокрутке вверх', () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true });
    vi.stubGlobal('matchMedia', matchMedia);
    const scrollTo = (y: number): void => {
      Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
    };
    try {
      scrollTo(0);
      renderWithProviders(<App />, { route: '/' });
      const launcher = screen.getByRole('button', { name: 'Открыть чат с помощником' });

      scrollTo(400);
      expect(launcher).toHaveAttribute('data-hidden', 'true');
      scrollTo(300);
      expect(launcher).not.toHaveAttribute('data-hidden');
      expect(matchMedia).toHaveBeenCalledWith('(max-width: 639px)');
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    }
  });

  it('на компьютере при прокрутке кнопка остаётся', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    try {
      renderWithProviders(<App />, { route: '/' });
      const launcher = screen.getByRole('button', { name: 'Открыть чат с помощником' });
      Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(launcher).not.toHaveAttribute('data-hidden');
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    }
  });

  it('спрятанная кнопка не ловит касание, а подвал на телефоне оставляет под неё место', () => {
    expect(ruleBody(".chat-launcher[data-hidden='true']")).toContain('pointer-events: none');
    expect(ruleBody('  .site-footer-inner')).toMatch(/padding-bottom: calc\(96px/);
    renderWithProviders(<App />, { route: '/' });
    expect(document.querySelector('footer .site-footer-inner')).not.toBeNull();
  });
});

describe('п. 2: цели нажатия не меньше 44 px', () => {
  it('ссылки подвала, ссылка «На главную» и логотип в шапке', async () => {
    renderWithProviders(<App />, { route: '/nowhere' });

    const footerLinks = within(screen.getByRole('contentinfo')).getAllByRole('link');
    expect(footerLinks.length).toBeGreaterThan(3);
    for (const link of footerLinks) {
      expect(link.className).toContain('touch-target');
      expect(link.className).toContain('min-w-[44px]');
    }

    expect(screen.getByRole('link', { name: 'На главную' }).className).toContain('touch-target');
    const logo = (await screen.findAllByAltText('RenovateAM'))[0]?.closest('a');
    expect(logo?.className).toContain('min-w-[44px]');
  });
});

describe('п. 3–4: новая заявка на телефоне', () => {
  it('расчёт стоит до формы, кнопка отправки во всю ширину, на телефоне предлагают сфотографировать', async () => {
    storeEstimate();
    renderWithProviders(<App />, { route: '/requests/new', user: makeUser() });

    const estimate = await screen.findByRole('heading', { name: 'Расчёт, приложенный к заявке' });
    expect(estimate.closest('aside')?.className).toContain('order-first');
    expect(screen.getByRole('button', { name: 'Отправить заявку' }).className).toContain('w-full');
    const touch = screen.getAllByText('Сфотографируйте план или выберите файл');
    expect(touch[0]?.className).toContain('only-coarse-pointer');
    expect(screen.queryByText('Файлов пока нет')).not.toBeInTheDocument();
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{\s+\.only-fine-pointer \{\s+display: none;/);
  });
});

describe('п. 5–6: заголовок вкладки и превью ссылки', () => {
  it('у каждой страницы свой заголовок', async () => {
    const view = renderWithProviders(<App />, { route: '/login' });
    await waitFor(() => expect(document.title).toBe('Вход | RenovateAM'));
    view.unmount();

    renderWithProviders(<App />, { route: '/nowhere' });
    await waitFor(() => expect(document.title).toBe('Страница не найдена | RenovateAM'));
  });

  it('главная — с фразой о продукте', async () => {
    renderWithProviders(<App />, { route: '/' });
    await waitFor(() =>
      expect(document.title).toBe('RenovateAM: стоимость ремонта до выезда замерщика'),
    );
  });

  it('у ссылки на сайт есть картинка-превью по абсолютному адресу, и файл на месте', () => {
    const image = /property="og:image" content="https:\/\/renovateam\.am\/brand\/([^"]+)"/.exec(
      INDEX_HTML,
    );
    expect(image).not.toBeNull();
    expect(existsSync(resolve(__dirname, '../public/brand', image![1]!))).toBe(true);
    expect(INDEX_HTML).toContain('name="twitter:card" content="summary_large_image"');
  });
});

describe('п. 8–13: главная', () => {
  it('нет надзаголовков и блока из четырёх одинаковых карточек', () => {
    renderWithProviders(<App />, { route: '/' });
    // Подвал со своими ссылками «Пакеты работ» и «Порядок работы» не в счёт:
    // проверяется только содержимое страницы.
    const main = screen.getByRole('main');
    for (const gone of ['Армения · расчёт в драмах', 'Пакеты работ', 'Порядок работы']) {
      expect(within(main).queryByText(gone)).not.toBeInTheDocument();
    }
    expect(within(main).queryByText('Цена до выезда')).not.toBeInTheDocument();
  });

  it('у карточки пакета есть действие, и оно выбирает этот пакет в калькуляторе', async () => {
    renderWithProviders(<App />, { route: '/' });
    const actions = screen.getAllByRole('link', { name: 'Посчитать для моей площади' });
    expect(actions.map((link) => link.getAttribute('href'))).toEqual([
      '/?workScope=ROUGH#calculator',
      '/?workScope=FINISHING#calculator',
      '/?workScope=TURNKEY#calculator',
    ]);

    await userEvent.click(actions[0]!);
    expect(screen.getByLabelText('Объём работ')).toHaveValue('ROUGH');
    expect(screen.getByLabelText(/Площадь/)).toHaveFocus();

    // Повторный выбор того же пакета после ручной правки: адрес тот же,
    // а пакет снова выбран и фокус снова в площади.
    await userEvent.selectOptions(screen.getByLabelText('Объём работ'), 'TURNKEY');
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Пакет отделки' })).getByRole('radio', {
        name: 'Дизайнерский',
      }),
    );
    await userEvent.click(actions[0]!);
    expect(screen.getByLabelText('Объём работ')).toHaveValue('ROUGH');
    expect(
      within(screen.getByRole('group', { name: 'Пакет отделки' })).getByRole('radio', {
        name: 'Стандартный',
      }),
    ).toBeChecked();
    expect(screen.getByLabelText(/Площадь/)).toHaveFocus();
  });

  it('пакет из ссылки заменяет дизайнерский: цена у стандартного пакета есть', () => {
    storeEstimate({ finishPackage: 'DESIGNER' });
    renderWithProviders(<App />, { route: '/?workScope=FINISHING#calculator' });
    expect(screen.getByLabelText('Объём работ')).toHaveValue('FINISHING');
    const standard = within(screen.getByRole('group', { name: 'Пакет отделки' })).getByRole(
      'radio',
      { name: 'Стандартный' },
    );
    expect(standard).toBeChecked();
  });

  it('в шапке главное действие для гостя и клиента, но не для сотрудника', () => {
    const guest = renderWithProviders(<App />, { route: '/estimate' });
    const cta = within(screen.getByRole('banner')).getByRole('link', { name: 'Узнать цену' });
    expect(cta).toHaveAttribute('href', '/#calculator');
    // «Калькулятор» больше не выглядит нажатым пунктом меню на главной.
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: 'Калькулятор' })).toBe(
      null,
    );
    guest.unmount();

    // Клиент — не сотрудник: кнопка у него есть, и в кабинете тоже.
    const client = renderWithProviders(<App />, { route: '/estimate', user: makeUser() });
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Узнать цену' }),
    ).toBeInTheDocument();
    client.unmount();

    renderWithProviders(<App />, { route: '/admin', user: makeUser({ role: 'ESTIMATOR' }) });
    expect(
      within(screen.getByRole('banner')).queryByRole('link', { name: 'Узнать цену' }),
    ).not.toBeInTheDocument();
  });
});

describe('п. 14–18: результат расчёта', () => {
  it('вместо служебных коэффициентов — только надбавки, понятные клиенту', async () => {
    storeEstimate({
      objectType: 'HOUSE',
      condition: 'SECONDARY_WITH_DEMOLITION',
      ceilingHeight: 'FROM_3M',
    });
    renderWithProviders(<App />, { route: '/estimate' });

    expect(
      await screen.findByText('Что повлияло на цену', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    const rows = (label: string): string =>
      screen.getAllByText(label).at(-1)!.parentElement!.textContent ?? '';
    expect(rows('Частный дом')).toContain('+15 %');
    expect(rows('Вторичка с демонтажом')).toContain('+15 %');
    expect(rows('От 3 м')).toContain('+10 %');
    expect(screen.queryByText('Применённые коэффициенты')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('1.00');
  });

  it('без надбавок блока нет, срок одной строкой, гостя предупреждают о регистрации', async () => {
    storeEstimate();
    renderWithProviders(<App />, { route: '/estimate' });

    expect(
      await screen.findByText(/Расчёт действует до/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Что повлияло на цену')).not.toBeInTheDocument();
    expect(screen.queryByText(/Срок действия/)).not.toBeInTheDocument();
    // После даты «1 янв. 2027 г.» не ставится вторая точка.
    expect(screen.getByText(/Расчёт действует до/).textContent).not.toContain('..');
    expect(screen.getByText('Перед отправкой нужна регистрация. Это займёт минуту.')).toBeVisible();
  });

  it('вошедшему клиенту про регистрацию не пишут', async () => {
    storeEstimate();
    renderWithProviders(<App />, { route: '/estimate', user: makeUser() });
    expect(
      await screen.findByText(/Расчёт действует до/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/нужна регистрация/)).not.toBeInTheDocument();
  });

  it('дизайнерский пакет говорит, что подготовить, а не почему суммы нет', async () => {
    storeEstimate({ finishPackage: 'DESIGNER' });
    renderWithProviders(<App />, { route: '/estimate' });

    expect(await screen.findByText('Что подготовить к заявке')).toBeInTheDocument();
    expect(screen.getByText('План БТИ или технический паспорт')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ни ориентировочная');
  });

  it('у карточки результата нет полосы по одному краю', () => {
    expect(CSS).not.toMatch(/\.result-panel \{[^}]*border-top/);
  });
});

describe('п. 19–21: формы и движение', () => {
  it('правила пароля видны и тогда, когда пароль с ошибкой', async () => {
    renderWithProviders(<App />, { route: '/register' });
    await userEvent.type(screen.getByLabelText('Пароль'), '123');
    await userEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));

    const password = screen.getByLabelText('Пароль');
    await waitFor(() => expect(password).toHaveAttribute('aria-invalid', 'true'));
    expect(
      screen.getByText('Не короче 8 символов, минимум одна латинская буква (A-Z) и одна цифра'),
    ).toBeInTheDocument();
    expect(password.getAttribute('aria-describedby')).toMatch(/password-hint/);
    expect(password.getAttribute('aria-describedby')).toMatch(/password-error/);
  });

  it('у поля в фокусе одна обводка, а не две', () => {
    expect(ruleBody('  .field-control:focus,\n  .field-control:focus-visible')).toContain(
      'outline: none',
    );
  });

  it('чат закрывается с ease-out, как и открывается', () => {
    expect(ruleBody("  .chat-panel[data-state='closing']")).toContain('ease-out');
    expect(ruleBody("  .chat-overlay[data-state='closing']")).toContain('ease-out');
  });
});

describe('п. 12: кнопки-переключатели', () => {
  it('радиокнопки спрятаны только визуально: стрелки и Tab работают', async () => {
    renderWithProviders(<App />, { route: '/' });
    const group = screen.getByRole('group', { name: 'Тип объекта' });
    for (const radio of within(group).getAllByRole('radio')) {
      // `hidden` или `display: none` убрали бы вариант из порядка фокуса.
      expect(radio).not.toHaveAttribute('hidden');
      expect(radio.className).toBe('sr-only');
    }

    const apartment = within(group).getByRole('radio', { name: 'Квартира' });
    act(() => apartment.focus());
    await userEvent.keyboard('{ArrowRight}');
    expect(within(group).getByRole('radio', { name: 'Частный дом' })).toBeChecked();
  });

  it('у выбранного варианта видна рамка фокуса', () => {
    expect(ruleBody('  .segmented-option > input:focus-visible + span')).toMatch(
      /outline: 2px solid/,
    );
  });

  it('подпись переносится только между словами, внутри слова никогда', () => {
    const label = ruleBody('  .segmented-option > span');
    expect(label).toContain('min-width: 0');
    expect(label).toContain('overflow-wrap: normal');
    expect(label).toContain('word-break: normal');
    expect(label).not.toContain('anywhere');
    expect(label).not.toMatch(/hyphens: auto/);
  });

  it('группой столбиком ячейки одной высоты', () => {
    const column = ruleBody("  .segmented[data-layout='column']");
    expect(column).toContain('grid-auto-flow: row');
    expect(column).toContain('grid-auto-rows: 1fr');
  });
});

describe('pixel-perfect: соседние блоки одного размера', () => {
  /** Группа ячеек шириной 100 px с текстом заданной ширины. */
  function group(widths: number[]): HTMLElement {
    const root = document.createElement('div');
    for (const width of widths) {
      const option = document.createElement('label');
      option.className = 'segmented-option';
      const span = document.createElement('span');
      span.dataset.width = String(width);
      Object.defineProperty(span, 'clientWidth', {
        get: () => (root.dataset.layout === 'column' ? 300 : 100),
      });
      option.append(span);
      root.append(option);
    }
    return root;
  }
  const measure = (label: HTMLElement): number => Number(label.dataset.width);

  it('все подписи влезают — строкой; хоть одна шире ячейки — вся группа столбиком', () => {
    expect(segmentedLayout(group([80, 100]), measure)).toBe('row');
    expect(segmentedLayout(group([80, 101]), measure)).toBe('column');
    expect(segmentedLayout(group([101, 80]), measure)).toBe('column');
  });

  it('мерится ширина текста, а не scrollWidth: слово, упёршееся в край, не пропускается', () => {
    // Отцентрованная подпись выступает поровну в обе стороны, и scrollWidth
    // этого не видит: он равен ширине ячейки.
    const node = group([110]);
    const span = node.querySelector('span')!;
    Object.defineProperty(span, 'scrollWidth', { get: () => span.clientWidth });
    expect(segmentedLayout(node, measure)).toBe('column');
  });

  it('замер идёт в строке, а не в прежнем столбике', () => {
    // В столбике ячейка широкая и подпись влезает; в строке нет. Мерить в
    // столбике значило бы вернуть группу в строку, где слово выпирает.
    const node = group([120]);
    node.dataset.layout = 'column';
    expect(segmentedLayout(node, measure)).toBe('column');
  });

  it('калькулятор в одну колонку: групп в паре, которые расходятся по высоте, нет', () => {
    renderWithProviders(<App />, { route: '/' });
    const form = document.querySelector('.calculator-form');
    expect(form?.className).not.toMatch(/grid-cols-2/);
    for (const child of Array.from(form?.children ?? [])) {
      expect(child.className).not.toMatch(/col-span/);
    }
    for (const fieldset of document.querySelectorAll('.segmented')) {
      expect(fieldset).toHaveAttribute('data-layout');
    }
  });

  it('пакеты сеткой 2 × 2, строки карточек выровнены подсеткой', () => {
    renderWithProviders(<App />, { route: '/' });
    const cards = document.querySelectorAll('.package-card');
    expect(cards).toHaveLength(4);
    expect(cards[0]!.parentElement!.className).toContain('sm:grid-cols-2');
    expect(cards[0]!.parentElement!.className).not.toMatch(/lg:grid-cols-4/);
    const card = ruleBody('  .package-card');
    expect(card).toContain('grid-row: span 3');
    expect(card).toContain('grid-template-rows: subgrid');
    for (const cta of screen.getAllByRole('link', {
      name: /Посчитать для моей площади|Выбрать этот пакет/,
    })) {
      expect(cta.className).toContain('whitespace-nowrap');
    }
    expect(ruleBody('  .package-title')).toContain('overflow-wrap: normal');
  });

  it('в шапке все элементы ряда одной высоты 48 px', () => {
    renderWithProviders(<App />, { route: '/' });
    const banner = screen.getByRole('banner');
    expect(within(banner).getByRole('button', { name: 'Меню' }).className).toContain(
      'min-h-[48px]',
    );
    expect(within(banner).getAllByAltText('RenovateAM')[0]!.closest('a')!.className).toContain(
      'min-h-[48px]',
    );
    // 44 у кнопок языка + 1 px отступа и 1 px рамки с каждой стороны.
    expect(ruleBody('  .language-switcher')).toContain('padding: 1px');
  });

  it('страница расчёта: заголовок над колонками, колонки с одной линии', async () => {
    storeEstimate();
    renderWithProviders(<App />, { route: '/estimate' });
    const title = await screen.findByRole('heading', { level: 1 }, { timeout: 3000 });
    await screen.findByText(/Расчёт действует до/, {}, { timeout: 3000 });
    const aside = document.querySelector('aside')!;
    expect(aside.className).not.toMatch(/pt-/);
    expect(title.parentElement!.contains(aside)).toBe(true);
    expect(aside.parentElement!.contains(title)).toBe(false);
  });

  it('строка данных: значение уходит на свою строку, а не рвётся', async () => {
    storeEstimate();
    renderWithProviders(<App />, { route: '/estimate' });
    const label = await screen.findByText('Площадь', { selector: 'dt' }, { timeout: 3000 });
    expect(label.className).toContain('whitespace-nowrap');
    expect(label.parentElement!.className).toContain('flex-wrap');
  });
});
