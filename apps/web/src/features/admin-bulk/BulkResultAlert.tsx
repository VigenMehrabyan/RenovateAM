/**
 * Итог массовой операции с неудачами или предупреждениями хранилища
 * (указания дизайнера §1.8, К-П2.32). Постоянный блок, сам не исчезает:
 * его нужно прочитать. Полный успех сюда не попадает, он идёт уведомлением.
 *
 * Причина неудачи берётся из словаря по коду строки отчёта
 * (`admin.bulk.reason.<CODE>`), текст сервера не показывается.
 */
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import type { BulkReportItem } from '@/lib/api-types';
import { summaryLine } from './report';
import type { ReportView } from './report';

const MAX_LISTED = 10;

export const BulkResultAlert = forwardRef<
  HTMLHeadingElement,
  {
    view: ReportView;
    /** Подпись записи: «№ 131» у заявок, имя или дата у лидов. */
    labelOf: (item: BulkReportItem) => string;
    retryDisabled?: boolean;
    onRetry: () => void;
    onClose: () => void;
  }
>(function BulkResultAlert({ view, labelOf, retryDisabled = false, onRetry, onClose }, ref) {
  const { t } = useTranslation();
  const { report, failedItems, skippedByCode, storageWarnings } = view;
  const listed = failedItems.slice(0, MAX_LISTED);
  const rest = failedItems.length - listed.length;

  return (
    <div
      role="status"
      className="mt-3 rounded-xl border border-ink-200 border-l-[3px] border-l-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-700"
    >
      <h2 ref={ref} tabIndex={-1} className="text-sm font-semibold text-amber-700">
        {summaryLine(t, report)}
      </h2>

      {listed.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {listed.map((item) => (
            <li key={item.id}>
              {t('admin.bulk.result.failedItem', {
                label: labelOf(item),
                reason: t(`admin.bulk.reason.${item.code ?? 'INTERNAL_ERROR'}`),
              })}
            </li>
          ))}
          {rest > 0 ? <li>{t('admin.bulk.result.more', { count: rest })}</li> : null}
        </ul>
      ) : null}

      {skippedByCode.map(({ code, items }) => (
        <p key={code} className="mt-2">
          {t(`admin.bulk.skipped.${code}`, { labels: items.map(labelOf).join(', ') })}
        </p>
      ))}

      {storageWarnings.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {storageWarnings.map((item) => (
            <li key={item.id}>
              {t('admin.bulk.result.storage', {
                label: labelOf(item),
                count: item.filesNotDeleted,
              })}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-3">
        {failedItems.length > 0 ? (
          <Button type="button" variant="secondary" disabled={retryDisabled} onClick={onRetry}>
            {t('admin.bulk.retryFailed')}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
});
