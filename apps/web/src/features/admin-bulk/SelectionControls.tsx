/**
 * Чекбоксы выбора и баннер «выбрать все по фильтрам» (указания дизайнера
 * §1.4, §1.5). Одни на очередь заявок и лиды чата (К-П4.1).
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import type { BannerState, HeaderState } from './use-row-selection';

const BOX_LABEL = 'flex h-11 w-11 items-center justify-center';
const BOX_INPUT = 'h-5 w-5 accent-accent-500';

/**
 * Чекбокс строки: площадь касания 44 × 44 (`label`), сам флажок 20 px.
 * `data-row-ignore`: клик по нему не открывает запись (К-П1.3).
 */
export function RowCheckbox({
  checked,
  label,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: () => void;
}): JSX.Element {
  return (
    <label
      data-row-ignore=""
      className={`${BOX_LABEL} ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
    >
      <input
        type="checkbox"
        className={`${BOX_INPUT} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={onChange}
      />
    </label>
  );
}

/**
 * Чекбокс шапки «выбрать все на этой странице». Неопределённое состояние
 * ставится свойством через ref: атрибута для него в разметке нет.
 */
export function SelectAllCheckbox({
  state,
  disabled = false,
  onToggle,
  visibleLabel = false,
}: {
  state: HeaderState;
  disabled?: boolean;
  onToggle: () => void;
  /** На телефоне подпись видна рядом с флажком, в шапке таблицы скрыта. */
  visibleLabel?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  const label = t('admin.selection.selectPage');

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);

  return (
    <label
      data-row-ignore=""
      className={`inline-flex min-h-11 items-center ${
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
      }`}
    >
      <span className={BOX_LABEL}>
        <input
          ref={ref}
          type="checkbox"
          className={`${BOX_INPUT} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          checked={state === 'all'}
          disabled={disabled}
          aria-label={visibleLabel ? undefined : label}
          onChange={onToggle}
        />
      </span>
      {visibleLabel ? <span className="text-sm text-ink-700">{label}</span> : null}
    </label>
  );
}

/** Баннер уровня 2: «выбраны все N на странице, выбрать все M по фильтрам». */
export function SelectionBanner({
  state,
  pageCount,
  total,
  limit,
  allSelectedLabel,
  disabled = false,
  onSelectAll,
  onSelectPage,
}: {
  state: BannerState;
  pageCount: number;
  total: number;
  limit: number;
  /** «Выбраны все заявки по текущим фильтрам: M.» или то же для лидов. */
  allSelectedLabel: string;
  disabled?: boolean;
  onSelectAll: () => void;
  onSelectPage: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  if (state === 'hidden') return null;

  return (
    <div
      role="status"
      className="selection-banner mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-accent-100 bg-accent-50 px-4 py-2 text-sm text-ink-800"
    >
      {state === 'all' ? (
        <>
          <span>{allSelectedLabel}</span>
          <Button
            type="button"
            variant="ghost"
            className="px-2"
            disabled={disabled}
            onClick={onSelectPage}
          >
            {t('admin.selection.selectPageOnly')}
          </Button>
        </>
      ) : (
        <>
          <span>
            {t('admin.selection.pageSelected', { count: pageCount })}
            {state === 'overLimit' ? ` ${t('admin.selection.overLimit', { total, limit })}` : null}
          </span>
          {state === 'offer' ? (
            <Button
              type="button"
              variant="ghost"
              className="px-2"
              disabled={disabled}
              onClick={onSelectAll}
            >
              {t('admin.selection.selectAllMatching', { total })}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
