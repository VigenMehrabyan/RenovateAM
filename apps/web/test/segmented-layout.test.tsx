import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { App } from '@/App';
import i18n from '@/i18n';
import { renderWithProviders } from './render';

/**
 * Пересчёт раскладки групп калькулятора: строкой или столбиком.
 *
 * В jsdom нет раскладки, поэтому геометрия подставляется: ширина текста
 * подписи — длина строки × `perChar`, ширина любого элемента — `cell`.
 * Проверяется связка хука: пересчёт при смене ширины (наблюдатель), языка
 * и после загрузки шрифтов, и что пересчёт идёт в следующем кадре, а не
 * внутри обратного вызова наблюдателя.
 */
let cell = 200;
let perChar = 5;
let observers: Array<() => void> = [];
let frames: Array<() => void> = [];
let fontsReady: () => void = () => undefined;
let fontListeners: Array<() => void> = [];

function layouts(): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const fieldset of document.querySelectorAll('fieldset')) {
    const name = fieldset.querySelector('legend')?.textContent ?? '';
    result[name] = fieldset.querySelector<HTMLElement>('.segmented')?.dataset.layout;
  }
  return result;
}

function flushFrames(): void {
  act(() => {
    const pending = frames;
    frames = [];
    pending.forEach((frame) => frame());
  });
}

beforeEach(() => {
  cell = 200;
  perChar = 5;
  observers = [];
  frames = [];
  fontListeners = [];
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => cell,
  });
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      return [{ width: this.toString().length * perChar }];
    },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      // Уведомление приходит только тому наблюдателю, которому поручили
      // следить за элементом.
      observe(): void {
        observers.push(this.callback);
      }
      disconnect(): void {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      ready: new Promise<void>((resolve) => {
        fontsReady = resolve;
      }),
      addEventListener: (_type: string, listener: () => void) => fontListeners.push(listener),
      removeEventListener: () => undefined,
    },
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  delete (document as { fonts?: unknown }).fonts;
  await act(() => i18n.changeLanguage('ru'));
});

describe('калькулятор: группа строкой или столбиком', () => {
  it('всё влезает — строкой; самая длинная подпись не влезла — её группа столбиком', () => {
    renderWithProviders(<App />, { route: '/' });
    expect(layouts()['Состояние объекта']).toBe('row');

    // «Вторичка с демонтажом» — 21 знак: 21 × 10 = 210 > 200.
    perChar = 10;
    cell = 199;
    observers.forEach((notify) => notify());
    flushFrames();

    expect(layouts()['Состояние объекта']).toBe('column');
    // «До 3 м» и «От 3 м» влезают и при такой ширине.
    expect(layouts()['Высота потолков']).toBe('row');
  });

  it('пересчёт по наблюдателю — в следующем кадре, а не внутри его вызова', () => {
    renderWithProviders(<App />, { route: '/' });
    perChar = 10;
    cell = 199;
    observers.forEach((notify) => notify());
    // Правка высоты прямо в обратном вызове давала в консоли
    // «ResizeObserver loop completed with undelivered notifications».
    expect(layouts()['Состояние объекта']).toBe('row');
    flushFrames();
    expect(layouts()['Состояние объекта']).toBe('column');
  });

  it('смена языка без перезагрузки пересчитывает раскладку', async () => {
    renderWithProviders(<App />, { route: '/' });
    expect(layouts()['Состояние объекта']).toBe('row');

    perChar = 12;
    await act(() => i18n.changeLanguage('en'));

    expect(screen.getByText('Property condition')).toBeInTheDocument();
    expect(layouts()['Property condition']).toBe('column');
  });

  it('после загрузки шрифтов пересчитывает раскладку', async () => {
    renderWithProviders(<App />, { route: '/' });
    expect(layouts()['Состояние объекта']).toBe('row');

    // Настоящий шрифт шире запасного: подпись больше не влезает.
    perChar = 10;
    await act(async () => {
      fontsReady();
      await Promise.resolve();
    });
    flushFrames();
    expect(layouts()['Состояние объекта']).toBe('column');

    // Армянское подмножество может догрузиться позже `fonts.ready`.
    perChar = 5;
    act(() => fontListeners.forEach((listener) => listener()));
    flushFrames();
    expect(layouts()['Состояние объекта']).toBe('row');
  });
});
