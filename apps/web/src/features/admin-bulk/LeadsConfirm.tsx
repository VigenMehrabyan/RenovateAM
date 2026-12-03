/**
 * Диалог удаления лидов чата (указания дизайнера §4.2, К-П4.4).
 *
 * Первой и жирной строкой идут «просили человека и не обработаны»: потерять
 * неотвеченного клиента хуже всего. Состав берётся у сервера
 * (`POST /admin/chat/sessions/bulk/preview`); один разговор со своей
 * страницы знает его сам.
 */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, Spinner } from '@/components/ui';
import { adminChatApi } from '@/features/chat/api';
import type { ChatBulkBody, ChatLeadsFilter, ChatLeadsPreview } from '@/features/chat/types';
import { BULK_MAX_BY_FILTER, TYPED_CONFIRM_THRESHOLD } from '@/lib/api-types';
import type { BulkReport } from '@/lib/api-types';
import { useErrorMessage } from '@/lib/use-error-message';
import { ConfirmDialog } from './ConfirmDialog';
import { useBulkConfirm } from './use-bulk-confirm';

export type LeadsSelection =
  { kind: 'ids'; ids: string[] } | { kind: 'all'; filter: ChatLeadsFilter; total: number };

export interface SingleLead {
  handled: boolean;
  handoffRequested: boolean;
}

const FLAG_BOX =
  'mt-3 rounded-md border border-amber-100 bg-amber-50 px-3 py-2 text-sm text-amber-700';

export function LeadsConfirm({
  selection,
  single,
  submit,
  onDone,
  onFailed,
  onCancel,
}: {
  selection: LeadsSelection;
  single?: SingleLead;
  submit: (body: ChatBulkBody) => Promise<BulkReport>;
  onDone: (report: BulkReport) => void;
  onFailed?: () => void;
  onCancel: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const toMessage = useErrorMessage();
  const allMatching = selection.kind === 'all';

  const flow = useBulkConfirm({
    allMatching,
    initialExpected: allMatching ? selection.total : selection.ids.length,
    submit: (expected) =>
      submit(
        selection.kind === 'all'
          ? { filter: selection.filter, expectedTotal: expected }
          : { ids: selection.ids },
      ),
    onDone,
    ...(onFailed ? { onFailed } : {}),
  });

  const previewBody =
    selection.kind === 'all' ? { filter: selection.filter } : { ids: selection.ids };
  const preview = useQuery({
    queryKey: ['admin', 'chat', 'preview', JSON.stringify(previewBody), flow.previewKey],
    queryFn: () => adminChatApi.bulkPreview(previewBody),
    enabled: single === undefined,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  const { syncTotal } = flow;
  useEffect(() => {
    if (preview.data) syncTotal(preview.data.total);
  }, [preview.data]);

  const count = flow.expected;
  const loading = single === undefined && !preview.data;
  const typed = allMatching || count > TYPED_CONFIRM_THRESHOLD ? count : null;

  return (
    <ConfirmDialog
      tone="danger"
      title={single ? t('admin.confirm.leadOneTitle') : t('admin.confirm.leadsTitle', { count })}
      warning={<Alert tone="danger">{t('admin.confirm.leadsWarning')}</Alert>}
      confirmLabel={t('admin.bulk.delete')}
      pendingLabel={t('admin.confirm.deleting')}
      requireCount={typed}
      typeLabel={t('admin.confirm.typeCountLeads', { count })}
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
      {single ? <SingleLeadFlags single={single} /> : null}
      {loading && !preview.error ? <Spinner label={t('common.loading')} /> : null}
      {preview.data ? <LeadsComposition preview={preview.data} /> : null}
    </ConfirmDialog>
  );
}

function SingleLeadFlags({ single }: { single: SingleLead }): JSX.Element | null {
  const { t } = useTranslation();
  if (single.handled) return null;
  return (
    <div className={FLAG_BOX}>
      <p className="font-semibold">
        {single.handoffRequested
          ? t('admin.confirm.leadOneHandoff')
          : t('admin.confirm.leadOneUnhandled')}
      </p>
    </div>
  );
}

function LeadsComposition({ preview }: { preview: ChatLeadsPreview }): JSX.Element | null {
  const { t } = useTranslation();
  if (preview.unhandled === 0 && preview.handoffUnhandled === 0) return null;
  return (
    <div className={FLAG_BOX}>
      {preview.handoffUnhandled > 0 ? (
        <p className="font-semibold">
          {t('admin.confirm.leadsHandoffUnhandled', { count: preview.handoffUnhandled })}
        </p>
      ) : null}
      {preview.unhandled > 0 ? (
        <p>{t('admin.confirm.leadsUnhandled', { count: preview.unhandled })}</p>
      ) : null}
    </div>
  );
}
