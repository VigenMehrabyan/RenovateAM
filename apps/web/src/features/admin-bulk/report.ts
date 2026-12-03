/**
 * Разбор отчёта массовой операции (контракт §3.3, `BulkReport`) в то, что
 * показывает страница: строка итога, неудачи, пропуски по причинам,
 * предупреждения хранилища.
 */
import type { TFunction } from 'i18next';
import type { BulkItemCode, BulkReport, BulkReportItem } from '@/lib/api-types';

export type BulkVerb = 'archived' | 'restored' | 'deleted';

export function verbOf(action: BulkReport['action']): BulkVerb {
  return action === 'ARCHIVE' ? 'archived' : action === 'RESTORE' ? 'restored' : 'deleted';
}

export interface ReportView {
  report: BulkReport;
  failedItems: BulkReportItem[];
  skippedByCode: Array<{ code: BulkItemCode; items: BulkReportItem[] }>;
  storageWarnings: BulkReportItem[];
  /** Есть что читать: неудачи или файлы, оставшиеся в хранилище. */
  needsAttention: boolean;
}

export function viewOf(report: BulkReport): ReportView {
  const failedItems = report.items.filter((item) => item.result === 'FAILED');
  const skipped = report.items.filter((item) => item.result === 'SKIPPED');
  const codes = [...new Set(skipped.map((item) => item.code ?? 'NOT_FOUND'))];
  const storageWarnings = report.items.filter(
    (item) => item.result === 'DONE' && item.filesNotDeleted > 0,
  );
  return {
    report,
    failedItems,
    skippedByCode: codes.map((code) => ({
      code,
      items: skipped.filter((item) => (item.code ?? 'NOT_FOUND') === code),
    })),
    storageWarnings,
    needsAttention: failedItems.length > 0 || storageWarnings.length > 0,
  };
}

/** «Удалено: 18. Пропущено: 1. Не удалось: 1.» Нулевые пропуски и неудачи не пишутся. */
export function summaryLine(t: TFunction, report: BulkReport): string {
  const parts = [t(`admin.bulk.result.${verbOf(report.action)}`, { count: report.done })];
  if (report.skipped > 0) parts.push(t('admin.bulk.result.skipped', { count: report.skipped }));
  if (report.failed > 0) parts.push(t('admin.bulk.result.failed', { count: report.failed }));
  return parts.join(' ');
}
