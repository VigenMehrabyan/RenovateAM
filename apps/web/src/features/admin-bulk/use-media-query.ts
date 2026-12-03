/**
 * Узкий экран (< 768 px): списки админки рисуются карточками, а не таблицей
 * (указания дизайнера §1.9, решение ведущего). Рисуется **один** вариант, а не
 * оба со скрытием CSS: иначе в DOM два чекбокса на запись.
 *
 * Запрос написан через `max-width`: без `matchMedia` (jsdom) и в заглушке
 * тестов, которая на всё отвечает «нет», остаётся таблица.
 */
import { useEffect, useState } from 'react';

export const NARROW_QUERY = '(max-width: 767.98px)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false;
}

export function useMediaQuery(query: string): boolean {
  const [value, setValue] = useState(() => matches(query));

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = (): void => setValue(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);

  return value;
}

export function useIsNarrow(): boolean {
  return useMediaQuery(NARROW_QUERY);
}
