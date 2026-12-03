/**
 * Панель действий с выбранными (указания дизайнера §1.6, К-П2.24).
 *
 * Стоит в потоке после списка и до пагинации, прилипает к низу окна
 * (`position: sticky`): пока список длиннее экрана, она видна, а в конце
 * страницы встаёт над пагинацией и её не перекрывает. Фиксированное
 * позиционирование не годится: на телефоне оно закрыло бы пагинацию.
 *
 * Действия идут равными колонками; между «В архив» и «Удалить навсегда»
 * 24 px, чтобы на телефоне не попасть пальцем в соседнюю (К-П2.10).
 * Нет права: кнопки нет совсем, а не выключенная.
 */
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui';
import { useIsNarrow } from './use-media-query';

export interface BulkAction {
  id: string;
  label: string;
  tone: 'neutral' | 'danger';
  onClick: () => void;
}

export const BulkActionBar = forwardRef<
  HTMLDivElement,
  {
    count: number;
    allMatching: boolean;
    actions: readonly BulkAction[];
    /** Какое действие сейчас выполняется: кнопка показывает «Отправляем...». */
    pendingId: string | null;
    onClear: () => void;
  }
>(function BulkActionBar({ count, allMatching, actions, pendingId, onClear }, ref) {
  const { t } = useTranslation();
  const narrow = useIsNarrow();
  const busy = pendingId !== null;
  if (count === 0 || actions.length === 0) return null;

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={t('admin.bulk.toolbar')}
      className="bulk-bar"
      data-single={actions.length === 1 ? 'true' : undefined}
    >
      <div className="bulk-bar-head">
        <p className="tnum min-w-0 flex-1 text-sm font-semibold text-ink-900" aria-live="polite">
          {allMatching
            ? t('admin.selection.countAll', { count })
            : t('admin.selection.count', { count })}
        </p>
        {/* Текстом на широком экране, крестиком на узком: армянское
            «Չեղարկել ընտրությունը» рядом со счётчиком не помещается в 328 px. */}
        {narrow ? (
          <button
            type="button"
            className="icon-button"
            aria-label={t('admin.selection.clear')}
            title={t('admin.selection.clear')}
            disabled={busy}
            onClick={onClear}
          >
            <Icon name="x" />
          </button>
        ) : (
          <Button type="button" variant="ghost" className="px-3" disabled={busy} onClick={onClear}>
            {t('admin.selection.clear')}
          </Button>
        )}
      </div>
      <div className="bulk-bar-actions">
        {actions.map((action) => (
          <Button
            key={action.id}
            type="button"
            variant={action.tone === 'danger' ? 'danger' : 'secondary'}
            className="px-3"
            disabled={busy}
            aria-busy={pendingId === action.id ? 'true' : undefined}
            onClick={action.onClick}
          >
            {pendingId === action.id ? t('admin.bulk.sending') : action.label}
          </Button>
        ))}
      </div>
    </div>
  );
});
