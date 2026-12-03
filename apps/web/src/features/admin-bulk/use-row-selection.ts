/**
 * Выбор строк списка (К-П2.23-К-П2.27), один на очередь заявок и лиды чата.
 *
 * Два уровня, как в почтовых клиентах:
 *  - `ids`: отмеченные строки, по идентификаторам. Чекбокс шапки отмечает
 *    всю текущую страницу;
 *  - `all`: все записи вкладки с текущими фильтрами, включая другие страницы.
 *    Сервер получает не список, а фильтр и ожидаемое число (К-П2.26).
 *
 * Сброс: смена `scopeKey` (вкладка, фильтры, сортировка) снимает всё;
 * смена страницы снимает отмеченные строки, но режим «все по фильтру» держит,
 * пока фильтры те же (К-П2.27).
 */
import { useCallback, useMemo, useState } from 'react';

export type SelectionMode = 'none' | 'ids' | 'all';
export type HeaderState = 'none' | 'some' | 'all';
/** Состояние баннера «выбрать все M» (указания дизайнера, §1.5). */
export type BannerState = 'hidden' | 'offer' | 'all' | 'overLimit';

interface State {
  mode: SelectionMode;
  ids: ReadonlySet<string>;
  scopeKey: string;
  pageKey: string;
}

export interface RowSelection {
  mode: SelectionMode;
  ids: ReadonlySet<string>;
  /** Сколько записей затронет операция. */
  count: number;
  headerState: HeaderState;
  bannerState: BannerState;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Чекбокс шапки: из «все» снимает выбор целиком, иначе отмечает страницу. */
  toggleHeader: () => void;
  selectAllMatching: () => void;
  selectPageOnly: () => void;
  clear: () => void;
  /** После операции в выборе остаются только неудавшиеся (К-П2.32). */
  keepOnly: (ids: readonly string[]) => void;
}

const EMPTY: ReadonlySet<string> = new Set();

export function useRowSelection({
  scopeKey,
  pageKey,
  pageIds,
  total,
  limit,
}: {
  /** Вкладка + фильтры + сортировка. */
  scopeKey: string;
  /** Номер страницы. */
  pageKey: string;
  /** Идентификаторы строк текущей страницы. */
  pageIds: readonly string[];
  /** Сколько записей по фильтру. */
  total: number;
  /** Предел режима «все по фильтру». */
  limit: number;
}): RowSelection {
  const [state, setState] = useState<State>({ mode: 'none', ids: EMPTY, scopeKey, pageKey });

  // Сброс при смене области или страницы делается во время отрисовки, а не
  // эффектом: иначе один кадр показывал бы прежний выбор над новыми строками.
  let current = state;
  if (state.scopeKey !== scopeKey) {
    current = { mode: 'none', ids: EMPTY, scopeKey, pageKey };
  } else if (state.pageKey !== pageKey) {
    current =
      state.mode === 'all'
        ? { ...state, pageKey }
        : { mode: 'none', ids: EMPTY, scopeKey, pageKey };
  }
  if (current !== state) setState(current);

  const { mode, ids } = current;

  const update = useCallback(
    (next: (previous: State) => Pick<State, 'mode' | 'ids'>) =>
      setState((previous) => ({ ...previous, ...next(previous) })),
    [],
  );

  const pageIdsKey = pageIds.join(',');
  // Ключ строкой: массив `pageIds` новый на каждой отрисовке, а состав тот же.
  const pageSet = useMemo(() => new Set(pageIdsKey ? pageIdsKey.split(',') : []), [pageIdsKey]);

  const selectedOnPage = pageIds.filter((id) => ids.has(id)).length;
  const headerState: HeaderState =
    mode === 'all' || (pageIds.length > 0 && selectedOnPage === pageIds.length)
      ? 'all'
      : selectedOnPage > 0
        ? 'some'
        : 'none';

  let bannerState: BannerState = 'hidden';
  if (mode === 'all') bannerState = 'all';
  else if (headerState === 'all' && total > pageIds.length) {
    bannerState = total > limit ? 'overLimit' : 'offer';
  }

  const toggle = useCallback(
    (id: string) =>
      update((previous) => {
        if (previous.mode === 'all') {
          // Исключений из «всех по фильтру» сервер не принимает: снятие одной
          // строки возвращает обычный выбор (страница без этой строки).
          const next = new Set(pageSet);
          next.delete(id);
          return { mode: next.size > 0 ? 'ids' : 'none', ids: next };
        }
        const next = new Set(previous.ids);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { mode: next.size > 0 ? 'ids' : 'none', ids: next };
      }),
    [update, pageSet],
  );

  const selectPage = useCallback(
    () =>
      update(() => ({
        mode: pageSet.size > 0 ? 'ids' : 'none',
        ids: new Set(pageSet),
      })),
    [update, pageSet],
  );

  const clear = useCallback(() => update(() => ({ mode: 'none', ids: EMPTY })), [update]);

  const toggleHeader = useCallback(() => {
    if (headerState === 'all') clear();
    else selectPage();
  }, [headerState, clear, selectPage]);

  const selectAllMatching = useCallback(
    () => update(() => ({ mode: 'all', ids: EMPTY })),
    [update],
  );

  const keepOnly = useCallback(
    (keep: readonly string[]) =>
      update(() => ({ mode: keep.length > 0 ? 'ids' : 'none', ids: new Set(keep) })),
    [update],
  );

  const isSelected = useCallback((id: string) => mode === 'all' || ids.has(id), [mode, ids]);

  return {
    mode,
    ids,
    count: mode === 'all' ? total : ids.size,
    headerState,
    bannerState,
    isSelected,
    toggle,
    toggleHeader,
    selectAllMatching,
    selectPageOnly: selectPage,
    clear,
    keepOnly,
  };
}
