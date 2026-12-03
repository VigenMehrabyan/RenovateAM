import { useCallback, useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/toast';
import { Alert, Button, EmptyState, Field, Page, Select, Spinner } from '@/components/ui';
import { BulkActionBar } from '@/features/admin-bulk/BulkActionBar';
import { BulkResultAlert } from '@/features/admin-bulk/BulkResultAlert';
import { LeadsConfirm } from '@/features/admin-bulk/LeadsConfirm';
import type { LeadsSelection } from '@/features/admin-bulk/LeadsConfirm';
import {
  RowCheckbox,
  SelectAllCheckbox,
  SelectionBanner,
} from '@/features/admin-bulk/SelectionControls';
import { summaryLine, viewOf } from '@/features/admin-bulk/report';
import type { ReportView } from '@/features/admin-bulk/report';
import { useIsNarrow } from '@/features/admin-bulk/use-media-query';
import { useRowLink } from '@/features/admin-bulk/use-row-link';
import { useRowSelection } from '@/features/admin-bulk/use-row-selection';
import { isStaff, useAuth, useCan } from '@/features/auth/auth-context';
import { adminChatApi } from '@/features/chat/api';
import type { AdminChatSessionRow } from '@/features/chat/types';
import { BULK_MAX_BY_FILTER } from '@/lib/api-types';
import type { BulkReport, BulkReportItem } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';

/** Значение фильтра «обработан»: пустое — все (docs/CHAT.md §5.2). */
type HandledFilter = '' | 'false' | 'true';

const PER_PAGE = 20;

interface ResultState {
  view: ReportView;
  scopeKey: string;
  /** Подписи лидов на момент операции: у удалённых их больше не спросить. */
  labels: Record<string, string>;
}

/**
 * Список лидов из чата (docs/CHAT.md §5.2, §7.4).
 *
 * Та же механика, что в очереди заявок (`AdminQueuePage`), и те же
 * компоненты: клик по всей строке, выбор строк, «все по фильтру», панель
 * действий с одной кнопкой «Удалить», отчёт о частичном выполнении (К-П4.1).
 * Архива у лидов нет (решение заказчика), отметка «обработан» остаётся.
 */
export function AdminChatPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const can = useCan();
  const toMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const toast = useToast();
  const narrow = useIsNarrow();
  const rowLink = useRowLink();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const allowed = isStaff(user);
  const selectable = can('chat.leads.delete');
  const [handled, setHandled] = useState<HandledFilter>('');
  const [pageState, setPageState] = useState({ handled, page: 1 });
  if (pageState.handled !== handled) setPageState({ handled, page: 1 });
  const page = pageState.handled === handled ? pageState.page : 1;
  const setPage = useCallback((next: number) => setPageState({ handled, page: next }), [handled]);

  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useQuery({
    queryKey: ['admin', 'chat', 'sessions', handled, page],
    queryFn: () =>
      adminChatApi.sessions({
        ...(handled === '' ? {} : { handled: handled === 'true' }),
        page,
        perPage: PER_PAGE,
      }),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const scopeKey = handled;
  const selection = useRowSelection({
    scopeKey,
    pageKey: String(page),
    pageIds: items.map((item) => item.id),
    total,
    limit: BULK_MAX_BY_FILTER,
  });

  const [dialog, setDialog] = useState<LeadsSelection | null>(null);
  const [result, setResult] = useState<ResultState | null>(null);
  const [focusTo, setFocusTo] = useState<'heading' | 'result' | null>(null);
  const shownResult = result && result.scopeKey === scopeKey ? result : null;
  const failedIds = new Set(shownResult?.view.failedItems.map((item) => item.id) ?? []);
  const busy = dialog !== null;

  useEffect(() => {
    if (focusTo === 'result') resultRef.current?.focus();
    if (focusTo === 'heading') headingRef.current?.focus();
    if (focusTo) setFocusTo(null);
  }, [focusTo]);

  useEffect(() => {
    if (!data || isPlaceholderData || data.items.length > 0 || page <= 1) return;
    setPage(Math.max(1, Math.ceil(data.total / PER_PAGE)));
  }, [data, isPlaceholderData, page, setPage]);

  const refreshList = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['admin', 'chat', 'sessions'] }),
    [queryClient],
  );

  const labelOfRow = (row: AdminChatSessionRow): string =>
    row.name ?? formatDateTime(row.createdAt, i18n.language);

  const handleReport = (report: BulkReport): void => {
    setDialog(null);
    void refreshList();
    const view = viewOf(report);
    if (view.needsAttention) {
      setResult({
        view,
        scopeKey,
        labels: Object.fromEntries(items.map((row) => [row.id, labelOfRow(row)])),
      });
      selection.keepOnly(view.failedItems.map((item) => item.id));
      setFocusTo('result');
      return;
    }
    setResult(null);
    selection.clear();
    toast.show({ tone: 'success', text: summaryLine(t, report) });
    setFocusTo('heading');
  };

  const start = (): void => {
    if (busy) return;
    setDialog(
      selection.mode === 'all'
        ? {
            kind: 'all',
            filter: handled === '' ? {} : { handled: handled === 'true' },
            total,
          }
        : { kind: 'ids', ids: [...selection.ids] },
    );
  };

  const labelOf = (item: BulkReportItem): string =>
    shownResult?.labels[item.id] ?? t('common.notSet');

  const lastPage = Math.max(1, Math.ceil(total / PER_PAGE));
  const listBusy = isFetching && isPlaceholderData;
  const listProps: ListProps = {
    items,
    selectable,
    selection,
    failedIds,
    busy: listBusy,
    disabled: busy || listBusy,
    rowLink,
    language: i18n.language,
  };

  return (
    <Page dense>
      <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">
        {t('admin.chat.title')}
      </h1>
      <p className="mt-2 max-w-prose text-sm text-ink-600">{t('admin.chat.lead')}</p>

      <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field id="chat-filter-handled" label={t('admin.chat.filterHandled')}>
          <Select
            id="chat-filter-handled"
            value={handled}
            onChange={(event) => setHandled(event.target.value as HandledFilter)}
          >
            <option value="">{t('admin.chat.filterAll')}</option>
            <option value="false">{t('admin.chat.filterOpen')}</option>
            <option value="true">{t('admin.chat.filterDone')}</option>
          </Select>
        </Field>
      </div>

      {isLoading || !allowed ? <Spinner label={t('common.loading')} /> : null}

      {error ? (
        <div className="mt-5">
          <Alert tone="danger" title={t('errors.title')}>
            {toMessage(error)}
          </Alert>
          {data ? null : (
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              onClick={() => void refetch()}
            >
              {t('common.retry')}
            </Button>
          )}
        </div>
      ) : null}

      {data ? (
        <>
          <p className="tnum mt-6 text-sm text-ink-600">
            {t('admin.chat.total', { count: data.total })}
          </p>

          {shownResult ? (
            <BulkResultAlert
              ref={resultRef}
              view={shownResult.view}
              labelOf={labelOf}
              retryDisabled={busy}
              onRetry={start}
              onClose={() => setResult(null)}
            />
          ) : null}

          {selectable && items.length > 0 ? (
            <SelectionBanner
              state={selection.bannerState}
              pageCount={items.length}
              total={total}
              limit={BULK_MAX_BY_FILTER}
              allSelectedLabel={t('admin.selection.allLeadsSelected', { total })}
              disabled={busy}
              onSelectAll={selection.selectAllMatching}
              onSelectPage={selection.selectPageOnly}
            />
          ) : null}

          {items.length === 0 ? (
            handled === '' ? (
              <EmptyState title={t('admin.chat.emptyAll')} body={t('admin.chat.emptyAllHint')} />
            ) : (
              <EmptyState
                title={t('admin.list.emptyFiltered')}
                action={
                  <Button type="button" variant="secondary" onClick={() => setHandled('')}>
                    {t('admin.chat.resetFilter')}
                  </Button>
                }
              />
            )
          ) : narrow ? (
            <LeadCards {...listProps} />
          ) : (
            <LeadTable {...listProps} />
          )}

          {selectable ? (
            <BulkActionBar
              count={selection.count}
              allMatching={selection.mode === 'all'}
              actions={[
                {
                  id: 'delete',
                  label: t('admin.bulk.deleteLeads'),
                  tone: 'danger',
                  onClick: start,
                },
              ]}
              pendingId={null}
              onClear={selection.clear}
            />
          ) : null}

          {lastPage > 1 || page > 1 ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                {t('common.prev')}
              </Button>
              <span className="tnum whitespace-nowrap text-sm text-ink-600">
                {t('admin.chat.page', { page: data.page })}
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={data.page * data.perPage >= data.total}
                onClick={() => setPage(page + 1)}
              >
                {t('common.next')}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}

      {dialog ? (
        <LeadsConfirm
          selection={dialog}
          submit={(body) => adminChatApi.bulkDelete(body)}
          onDone={handleReport}
          onFailed={() => void refreshList()}
          onCancel={() => setDialog(null)}
        />
      ) : null}
    </Page>
  );
}

interface ListProps {
  items: AdminChatSessionRow[];
  selectable: boolean;
  selection: ReturnType<typeof useRowSelection>;
  failedIds: ReadonlySet<string>;
  busy: boolean;
  disabled: boolean;
  rowLink: ReturnType<typeof useRowLink>;
  language: string;
}

/** Ссылка строки: имя посетителя, без имени: «-» с понятным доступным именем. */
function LeadLink({
  row,
  language,
  className,
}: {
  row: AdminChatSessionRow;
  language: string;
  className: string;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <Link
      to={`/admin/chat/${row.id}`}
      className={`row-link touch-target inline-flex items-center underline ${className}`}
      {...(row.name
        ? {}
        : {
            'aria-label': t('admin.chat.openRowDated', {
              date: formatDateTime(row.createdAt, language),
            }),
          })}
    >
      {row.name ?? t('common.notSet')}
    </Link>
  );
}

function LeadFlags({ row }: { row: AdminChatSessionRow }): JSX.Element {
  const { t } = useTranslation();
  return (
    <span className="flex flex-wrap gap-1">
      {row.handoffRequested ? (
        <span className="pill border-amber-100 bg-amber-50 text-amber-700">
          {t('admin.chat.handoffFlag')}
        </span>
      ) : null}
      {row.handled ? (
        <span className="pill border-success-100 bg-success-50 text-success-600">
          {t('admin.chat.handledFlag')}
        </span>
      ) : null}
    </span>
  );
}

function LeadTable({
  items,
  selectable,
  selection,
  failedIds,
  busy,
  disabled,
  rowLink,
  language,
}: ListProps): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="mt-3 overflow-x-auto border border-ink-200 bg-white">
      <table className="data-table w-full min-w-[56rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-ink-200 text-left text-xs uppercase tracking-wide text-ink-500">
            {selectable ? (
              <th className="w-14 px-1 py-1 text-center font-medium">
                <SelectAllCheckbox
                  state={selection.headerState}
                  disabled={disabled}
                  onToggle={selection.toggleHeader}
                />
              </th>
            ) : null}
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.name')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.phone')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.email')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.question')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.createdAt')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.chat.columns.flags')}</th>
          </tr>
        </thead>
        <tbody aria-busy={busy ? 'true' : undefined} className={busy ? 'list-busy' : undefined}>
          {items.map((row) => {
            const selected = selectable && selection.isSelected(row.id);
            const date = formatDateTime(row.createdAt, language);
            return (
              <tr
                key={row.id}
                className="data-row border-b border-ink-100 last:border-b-0"
                data-selected={selected ? 'true' : undefined}
                {...rowLink(`/admin/chat/${row.id}`)}
              >
                {selectable ? (
                  <td className="w-14 px-1 py-1 text-center">
                    <RowCheckbox
                      checked={selected}
                      disabled={disabled}
                      label={t('admin.chat.selectRow', { date })}
                      onChange={() => selection.toggle(row.id)}
                    />
                  </td>
                ) : null}
                <td className="px-3 py-2">
                  <LeadLink row={row} language={language} className="text-accent-600" />
                  {failedIds.has(row.id) ? (
                    <span className="block text-xs text-danger-600">
                      {t('admin.bulk.failedMark')}
                    </span>
                  ) : null}
                </td>
                <td className="tnum whitespace-nowrap px-3 py-2">
                  {row.phone ?? t('common.notSet')}
                </td>
                <td className="px-3 py-2">
                  <span className="block max-w-[14rem] truncate">
                    {row.email ?? t('common.notSet')}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className="block max-w-[22rem] truncate">
                    {row.firstQuestion ?? t('common.notSet')}
                  </span>
                </td>
                <td className="tnum whitespace-nowrap px-3 py-2">{date}</td>
                <td className="px-3 py-2">
                  <LeadFlags row={row} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LeadCards({
  items,
  selectable,
  selection,
  failedIds,
  busy,
  disabled,
  rowLink,
  language,
}: ListProps): JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      {selectable ? (
        <div className="mt-3 flex min-h-11 items-center">
          <SelectAllCheckbox
            state={selection.headerState}
            disabled={disabled}
            onToggle={selection.toggleHeader}
            visibleLabel
          />
        </div>
      ) : null}
      <ul
        className={`mt-2 space-y-2 ${busy ? 'list-busy' : ''}`}
        aria-busy={busy ? 'true' : undefined}
      >
        {items.map((row) => {
          const selected = selectable && selection.isSelected(row.id);
          const date = formatDateTime(row.createdAt, language);
          return (
            <li
              key={row.id}
              className="data-card"
              data-selectable={selectable ? 'true' : undefined}
              data-selected={selected ? 'true' : undefined}
              {...rowLink(`/admin/chat/${row.id}`)}
            >
              {selectable ? (
                <RowCheckbox
                  checked={selected}
                  disabled={disabled}
                  label={t('admin.chat.selectRow', { date })}
                  onChange={() => selection.toggle(row.id)}
                />
              ) : null}
              <div className="min-w-0">
                <div className="flex min-h-11 items-center justify-between gap-3">
                  <LeadLink
                    row={row}
                    language={language}
                    className="min-w-0 font-semibold text-accent-500"
                  />
                  <span className="tnum whitespace-nowrap text-sm text-ink-600">{date}</span>
                </div>
                {failedIds.has(row.id) ? (
                  <p className="text-xs text-danger-600">{t('admin.bulk.failedMark')}</p>
                ) : null}
                <LeadFlags row={row} />
                {row.phone ? <p className="tnum mt-1 text-sm">{row.phone}</p> : null}
                {row.email ? <p className="email-text mt-1 text-sm">{row.email}</p> : null}
                {row.firstQuestion ? (
                  <p className="mt-1 line-clamp-2 text-sm text-ink-800">{row.firstQuestion}</p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
