/**
 * Клик по всей строке списка (К-П1.1-К-П1.4): строка таблицы или карточка
 * на телефоне открывает запись так же, как ссылка номера в ней.
 *
 * Строка не становится ссылкой и не получает `tabIndex`: единственная
 * остановка Tab и единственное, что объявляет программа чтения, это ссылка
 * номера внутри неё (К-П1.2). Обработчик висит на самой строке и решает, был
 * ли клик «по строке»:
 *  - цель внутри интерактивного элемента (ссылка, кнопка, чекбокс, `label`,
 *    поле, `[data-row-ignore]`): у него своё действие, строка молчит (К-П1.3);
 *  - после нажатия в строке выделен текст или указатель ушёл дальше 5 px:
 *    человек копирует телефон, а не открывает заявку (К-П1.4);
 *  - Ctrl/Cmd-клик и средняя кнопка открывают запись в новой вкладке, как
 *    сделала бы ссылка рядом.
 */
import { useCallback, useRef } from 'react';
import type { MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';

const INTERACTIVE = 'a, button, input, label, select, textarea, [data-row-ignore]';

/** Дальше этого указатель между нажатием и отпусканием: это выделение, а не клик. */
const DRAG_TOLERANCE_PX = 5;

function hitsInteractive(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const interactive = target.closest(INTERACTIVE);
  return interactive !== null && event.currentTarget.contains(interactive);
}

function hasSelectionInside(row: HTMLElement): boolean {
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
  if (!selection || selection.isCollapsed || selection.toString().trim() === '') return false;
  const { anchorNode, focusNode } = selection;
  return (
    (anchorNode !== null && row.contains(anchorNode)) ||
    (focusNode !== null && row.contains(focusNode))
  );
}

function openInNewTab(href: string): void {
  window.open(href, '_blank', 'noopener');
}

export interface RowLinkProps {
  onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  onAuxClick: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * Обработчики для строк одного списка. Хук вызывается один раз на список,
 * а `rowLink(href)` на каждую строку: строки рисуются циклом, и хук внутри
 * цикла вызывать нельзя.
 */
export function useRowLink(): (href: string) => RowLinkProps {
  const navigate = useNavigate();
  const pressed = useRef<{ x: number; y: number } | null>(null);

  return useCallback(
    (href: string): RowLinkProps => ({
      onMouseDown: (event) => {
        pressed.current = { x: event.clientX, y: event.clientY };
      },
      onClick: (event) => {
        const start = pressed.current;
        pressed.current = null;
        if (event.defaultPrevented || event.button !== 0) return;
        if (hitsInteractive(event)) return;
        if (
          start &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_TOLERANCE_PX
        ) {
          return;
        }
        if (hasSelectionInside(event.currentTarget)) return;
        if (event.metaKey || event.ctrlKey) {
          openInNewTab(href);
          return;
        }
        // Shift и Alt у ссылки значат «новое окно» и «скачать»: строка их не
        // изображает и ничего не делает.
        if (event.shiftKey || event.altKey) return;
        navigate(href);
      },
      onAuxClick: (event) => {
        if (event.button !== 1 || hitsInteractive(event)) return;
        openInNewTab(href);
      },
    }),
    [navigate],
  );
}
