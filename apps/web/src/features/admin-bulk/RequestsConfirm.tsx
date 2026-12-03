/**
 * Диалоги архивации и удаления заявок (указания дизайнера §2.3, §2.7).
 *
 * Состав для диалога удаления (разбивка по статусам, заявки со сметой или
 * решением клиента) у сайта есть не всегда: в режиме «все по фильтру» и даже
 * по `ids` очередь не знает, у какой заявки смета. Поэтому диалог берёт его
 * у сервера (`POST /admin/requests/bulk/preview`), а пока ответа нет,
 * подтверждение выключено. Одна заявка из карточки состав знает сама.
 */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, Spinner, StatusBadge } from '@/components/ui';
import { adminApi } from '@/lib/api';
import {
  BULK_MAX_BY_FILTER,
  OPEN_STATUSES,
  REQUEST_STATUSES,
  TYPED_CONFIRM_THRESHOLD,
} from '@/lib/api-types';
import type {
  BulkReport,
  RequestStatus,
  RequestsBulkBody,
  RequestsBulkFilter,
  RequestsPreview,
} from '@/lib/api-types';
import { useErrorMessage } from '@/lib/use-error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { useBulkConfirm } from './use-bulk-confirm';

export type RequestsSelection =
  { kind: 'ids'; ids: string[] } | { kind: 'all'; filter: RequestsBulkFilter; total: number };

/** Одна заявка из карточки: состав известен без предпросмотра. */
export interface SingleRequest {
  number: number;
  status: RequestStatus;
  hasQuote: boolean;
  hasDecision: boolean;
}

/** Статусы со сметой или решением клиента идут первыми и выделены. */
const FLAGGED_STATUSES: readonly RequestStatus[] = ['QUOTE_READY', 'ACCEPTED', 'REJECTED'];
const STATUS_ORDER: readonly RequestStatus[] = [
  ...FLAGGED_STATUSES,
  ...REQUEST_STATUSES.filter((status) => !FLAGGED_STATUSES.includes(status)),
];
const MAX_NUMBERS = 10;

export function RequestsConfirm({
  action,
  selection,
  single,
  openNumbers,
  submit,
  onDone,
  onFailed,
  onCancel,
}: {
  action: 'archive' | 'delete';
  selection: RequestsSelection;
  single?: SingleRequest;
  /** Архив по `ids`: номера незакрытых заявок среди выбранных, страница их знает. */
  openNumbers?: number[];
  submit: (body: RequestsBulkBody) => Promise<BulkReport>;
  onDone: (report: BulkReport) => void;
  onFailed?: () => void;
  onCancel: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const toMessage = useErrorMessage();
  const allMatching = selection.kind === 'all';
  const initial = allMatching ? selection.total : selection.ids.length;

  const flow = useBulkConfirm({
    allMatching,
    initialExpected: initial,
    submit: (expected) =>
      submit(
        selection.kind === 'all'
          ? { filter: selection.filter, expectedTotal: expected }
          : { ids: selection.ids },
      ),
    onDone,
    ...(onFailed ? { onFailed } : {}),
  });

  const needsPreview = single === undefined && (action === 'delete' || allMatching);
  const previewBody =
    selection.kind === 'all' ? { filter: selection.filter } : { ids: selection.ids };
  const preview = useQuery({
    queryKey: ['admin', 'requests', 'preview', JSON.stringify(previewBody), flow.previewKey],
    queryFn: () => adminApi.bulkPreview(previewBody),
    enabled: needsPreview,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  const { syncTotal } = flow;
  useEffect(() => {
    if (preview.data) syncTotal(preview.data.total);
    // Число сверяется один раз на каждый ответ предпросмотра.
  }, [preview.data]);

  const count = flow.expected;
  const loading = needsPreview && !preview.data;

  if (action === 'archive') {
    const openCount = preview.data
      ? OPEN_STATUSES.reduce((sum, status) => sum + (preview.data.byStatus[status] ?? 0), 0)
      : (openNumbers?.length ?? 0);
    return (
      <ConfirmDialog
        tone="neutral"
        title={
          single
            ? t('admin.confirm.archiveOneTitle', { number: single.number })
            : t('admin.confirm.archiveTitle', { count })
        }
        confirmLabel={t('admin.bulk.archive')}
        pendingLabel={t('admin.bulk.sending')}
        requireCount={null}
        pending={flow.pending}
        loading={loading || flow.overLimit}
        error={flow.error ?? (preview.error ? toMessage(preview.error) : null)}
        notice={flow.notice}
        resetKey={flow.resetKey}
        onConfirm={() => void flow.confirm()}
        onCancel={onCancel}
      >
        {loading && !preview.error ? <Spinner label={t('common.loading')} /> : null}
        {!loading ? (
          <p className="mt-3 text-sm text-ink-700">
            {single
              ? t('admin.confirm.archiveOneOpen')
              : openCount > 0
                ? t('admin.confirm.archiveOpen', { count: openCount })
                : t('admin.confirm.archiveOpenAll')}
            {openNumbers && openNumbers.length > 0 && !single ? (
              <span className="mt-1 block">{numbersLine(t, openNumbers, openNumbers.length)}</span>
            ) : null}
          </p>
        ) : null}
      </ConfirmDialog>
    );
  }

  const typed = allMatching || count > TYPED_CONFIRM_THRESHOLD ? count : null;

  return (
    <ConfirmDialog
      tone="danger"
      title={
        single
          ? t('admin.confirm.deleteOneTitle', { number: single.number })
          : t('admin.confirm.deleteTitle', { count })
      }
      warning={<Alert tone="danger">{t('admin.confirm.deleteWarning')}</Alert>}
      confirmLabel={t('admin.bulk.delete')}
      pendingLabel={t('admin.confirm.deleting')}
      requireCount={typed}
      typeLabel={t('admin.confirm.typeCount', { count })}
      pending={flow.pending}
      loading={loading || flow.overLimit}
      error={
        flow.error ??
        (preview.error ? toMessage(preview.error) : null) ??
        (flow.overLimit
          ? t('admin.selection.overLimit', { total: count, limit: BULK_MAX_BY_FILTER })
          : null)
      }
      notice={flow.notice}
      resetKey={flow.resetKey}
      onConfirm={() => void flow.confirm()}
      onCancel={onCancel}
    >
      {single ? <SingleFlags single={single} /> : null}
      {!single && loading && !preview.error ? <Spinner label={t('common.loading')} /> : null}
      {!single && preview.data ? <Composition preview={preview.data} /> : null}
    </ConfirmDialog>
  );
}

function numbersLine(
  t: ReturnType<typeof useTranslation>['t'],
  numbers: readonly number[],
  total: number,
): string {
  const listed = numbers
    .slice(0, MAX_NUMBERS)
    .map((number) => t('admin.bulk.requestLabel', { number }))
    .join(', ');
  const rest = total - Math.min(numbers.length, MAX_NUMBERS);
  return rest > 0 ? `${listed} ${t('admin.bulk.result.more', { count: rest })}` : listed;
}

const FLAG_BOX =
  'mt-3 rounded-md border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-700';

function SingleFlags({ single }: { single: SingleRequest }): JSX.Element | null {
  const { t } = useTranslation();
  if (!single.hasQuote && !single.hasDecision) return null;
  return (
    <div className={FLAG_BOX}>
      {single.hasQuote ? <p className="font-semibold">{t('admin.confirm.hasQuote')}</p> : null}
      {single.hasDecision ? (
        <p className="font-semibold">{t('admin.confirm.hasDecision')}</p>
      ) : null}
    </div>
  );
}

/** Состав удаляемого: заявки со сметой или решением и разбивка по статусам. */
function Composition({ preview }: { preview: RequestsPreview }): JSX.Element {
  const { t } = useTranslation();
  const rows = STATUS_ORDER.filter((status) => (preview.byStatus[status] ?? 0) > 0);

  return (
    <>
      {preview.flaggedTotal > 0 ? (
        <div className={FLAG_BOX}>
          <p className="font-semibold">
            {t('admin.confirm.withQuoteOrDecision', { count: preview.flaggedTotal })}
          </p>
          <p>
            {numbersLine(
              t,
              preview.flagged.map((item) => item.number),
              preview.flaggedTotal,
            )}
          </p>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div className="mt-3">
          <p className="text-sm font-medium text-ink-700">{t('admin.confirm.byStatus')}</p>
          <dl className="mt-1 space-y-1 text-sm">
            {rows.map((status) => (
              <div
                key={status}
                className={`flex items-center justify-between gap-3 py-0.5 ${
                  FLAGGED_STATUSES.includes(status) ? 'rounded-sm bg-amber-50 px-2' : 'px-2'
                }`}
              >
                <dt>
                  <StatusBadge status={status} label={t(`request.status.${status}`)} size="sm" />
                </dt>
                <dd className="tnum font-medium text-ink-800">{preview.byStatus[status]}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </>
  );
}
