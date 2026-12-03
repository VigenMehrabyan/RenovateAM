import { useCallback, useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/toast';
import {
  Alert,
  Button,
  EmptyState,
  Field,
  Money,
  Page,
  Select,
  Spinner,
  StatusBadge,
  TextInput,
} from '@/components/ui';
import { BulkActionBar } from '@/features/admin-bulk/BulkActionBar';
import type { BulkAction } from '@/features/admin-bulk/BulkActionBar';
import { BulkResultAlert } from '@/features/admin-bulk/BulkResultAlert';
import { RequestsConfirm } from '@/features/admin-bulk/RequestsConfirm';
import type { RequestsSelection } from '@/features/admin-bulk/RequestsConfirm';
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
import { adminApi } from '@/lib/api';
import { BULK_MAX_BY_FILTER, OPEN_STATUSES, REQUEST_STATUSES } from '@/lib/api-types';
import type {
  AdminQueueItem,
  BulkReport,
  BulkReportItem,
  RequestStatus,
  RequestsBulkBody,
  RequestsBulkFilter,
} from '@/lib/api-types';
import { formatDate } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';

type Tab = 'active' | 'archive';
type QueueAction = 'archive' | 'restore' | 'delete';

interface Filters {
  status: RequestStatus | '';
  phone: string;
  sort: 'createdAt:desc' | 'createdAt:asc';
}

const PAGE_SIZE = 20;
const DEFAULT_FILTERS: Filters = { status: '', phone: '', sort: 'createdAt:desc' };

interface ResultState {
  view: ReportView;
  scopeKey: string;
  action: QueueAction;
  /** Номера заявок на момент операции: у пропущенных «не найдена» номера в отчёте нет. */
  numbers: Record<string, number>;
}

/**
 * Очередь заявок: вкладки «Активные» и «Архив», выбор строк, массовые
 * архивация, возврат и удаление, клик по всей строке.
 *
 * Что видно, решают права из `/auth/me`, а не роль: без
 * `requests.archive.view` нет вкладок, без права на действия нет колонки
 * чекбоксов и панели. Сметчик видит очередь как раньше, плюс клик по строке.
 *
 * Ниже 768 px список рисуется карточками: таблица на телефоне показывала два
 * столбца из семи (указания дизайнера §1.9).
 */
export function AdminQueuePage(): JSX.Element {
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
  /** Не сотрудник: очередь не запрашивается вовсе, даже на кадр до редиректа. */
  const allowed = isStaff(user);

  const canSeeArchive = can('requests.archive.view');
  const [searchParams] = useSearchParams();
  const tab: Tab = canSeeArchive && searchParams.get('tab') === 'archive' ? 'archive' : 'active';

  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [phoneDraft, setPhoneDraft] = useState('');
  const scopeKey = `${tab}|${filters.status}|${filters.phone}|${filters.sort}`;
  // Страница принадлежит области: смена вкладки (в том числе кнопкой «назад»)
  // или фильтра возвращает на первую страницу (К-П2.4).
  const [pageState, setPageState] = useState({ scopeKey, page: 1 });
  if (pageState.scopeKey !== scopeKey) setPageState({ scopeKey, page: 1 });
  const page = pageState.scopeKey === scopeKey ? pageState.page : 1;
  const setPage = useCallback((next: number) => setPageState({ scopeKey, page: next }), [scopeKey]);

  const { data, isLoading, isFetching, isPlaceholderData, error, refetch } = useQuery({
    queryKey: ['admin', 'requests', tab, filters, page],
    queryFn: () =>
      adminApi.queue({
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.phone ? { phone: filters.phone } : {}),
        ...(canSeeArchive ? { archived: tab === 'archive' } : {}),
        sort: filters.sort,
        page,
        pageSize: PAGE_SIZE,
      }),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const actions: QueueAction[] = [
    ...(tab === 'active' && can('requests.archive') ? (['archive'] as const) : []),
    ...(tab === 'archive' && can('requests.restore') ? (['restore'] as const) : []),
    ...(can('requests.delete') ? (['delete'] as const) : []),
  ];
  const selectable = actions.length > 0;

  const selection = useRowSelection({
    scopeKey,
    pageKey: String(page),
    pageIds: items.map((item) => item.id),
    total,
    limit: BULK_MAX_BY_FILTER,
  });

  const [dialog, setDialog] = useState<{
    action: 'archive' | 'delete';
    selection: RequestsSelection;
    openNumbers?: number[];
  } | null>(null);
  const [pendingAction, setPendingAction] = useState<QueueAction | null>(null);
  const runLock = useRef(false);
  const [result, setResult] = useState<ResultState | null>(null);
  const [focusTo, setFocusTo] = useState<'heading' | 'result' | null>(null);
  const shownResult = result && result.scopeKey === scopeKey ? result : null;
  const failedIds = new Set(shownResult?.view.failedItems.map((item) => item.id) ?? []);
  const busy = pendingAction !== null || dialog !== null;

  useEffect(() => {
    if (focusTo === 'result') resultRef.current?.focus();
    if (focusTo === 'heading') headingRef.current?.focus();
    if (focusTo) setFocusTo(null);
  }, [focusTo]);

  // Операция опустошила последнюю страницу: на новую последнюю (К-П2.36).
  useEffect(() => {
    if (!data || isPlaceholderData || data.items.length > 0 || page <= 1) return;
    setPage(Math.max(1, Math.ceil(data.total / PAGE_SIZE)));
  }, [data, isPlaceholderData, page, setPage]);

  const filterBody: RequestsBulkFilter = {
    archived: tab === 'archive',
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.phone ? { phone: filters.phone } : {}),
  };

  const currentSelection = (): RequestsSelection =>
    selection.mode === 'all'
      ? { kind: 'all', filter: filterBody, total }
      : { kind: 'ids', ids: [...selection.ids] };

  const toBody = (chosen: RequestsSelection): RequestsBulkBody =>
    chosen.kind === 'all'
      ? { filter: chosen.filter, expectedTotal: chosen.total }
      : { ids: chosen.ids };

  const refreshList = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['admin', 'requests'] }),
    [queryClient],
  );

  const numbersNow = (): Record<string, number> =>
    Object.fromEntries(items.map((item) => [item.id, item.number]));

  const undoArchive = async (ids: string[]): Promise<void> => {
    try {
      const report = await adminApi.bulkRestore({ ids });
      toast.show({ tone: 'success', text: summaryLine(t, report) });
    } catch (caught) {
      toast.show({ tone: 'error', text: toMessage(caught) ?? t('errors.UNKNOWN') });
    }
    await refreshList();
  };

  const handleReport = (report: BulkReport, action: QueueAction): void => {
    setDialog(null);
    void refreshList();
    const view = viewOf(report);
    if (view.needsAttention) {
      setResult({ view, scopeKey, action, numbers: numbersNow() });
      selection.keepOnly(view.failedItems.map((item) => item.id));
      setFocusTo('result');
      return;
    }
    setResult(null);
    selection.clear();
    const doneIds = report.items.filter((item) => item.result === 'DONE').map((item) => item.id);
    toast.show({
      tone: 'success',
      text: summaryLine(t, report),
      ...(action === 'archive' && doneIds.length > 0
        ? { action: { label: t('toast.undo'), onClick: () => void undoArchive(doneIds) } }
        : {}),
    });
    setFocusTo('heading');
  };

  /** Операция без диалога: «Вернуть» и архив закрытых заявок. */
  const runDirect = async (action: QueueAction, body: RequestsBulkBody): Promise<void> => {
    if (runLock.current) return;
    runLock.current = true;
    setPendingAction(action);
    try {
      const report =
        action === 'restore' ? await adminApi.bulkRestore(body) : await adminApi.bulkArchive(body);
      handleReport(report, action);
    } catch (caught) {
      toast.show({ tone: 'error', text: toMessage(caught) ?? t('errors.UNKNOWN') });
      void refreshList();
    } finally {
      runLock.current = false;
      setPendingAction(null);
    }
  };

  const start = (action: QueueAction): void => {
    if (busy) return;
    const chosen = currentSelection();
    if (action === 'restore') {
      void runDirect('restore', toBody(chosen));
      return;
    }
    if (action === 'delete' || chosen.kind === 'all') {
      setDialog({ action, selection: chosen });
      return;
    }
    // Архив по `ids`: подтверждение нужно, только если среди выбранных есть
    // незакрытые; статус неизвестен (строка не на этой странице): спросим.
    const chosenIds = new Set(chosen.ids);
    const known = items.filter((item) => chosenIds.has(item.id));
    const open = known.filter((item) => OPEN_STATUSES.includes(item.status));
    if (open.length === 0 && known.length === chosen.ids.length) {
      void runDirect('archive', toBody(chosen));
      return;
    }
    setDialog({ action, selection: chosen, openNumbers: open.map((item) => item.number) });
  };

  const labelOf = (item: BulkReportItem): string => {
    const number = item.number ?? shownResult?.numbers[item.id];
    return number === undefined ? t('common.notSet') : t('admin.bulk.requestLabel', { number });
  };

  const resetFilters = (): void => {
    setPhoneDraft('');
    setFilters(DEFAULT_FILTERS);
  };

  const filtersActive = Boolean(filters.status || filters.phone);
  const listBusy = isFetching && isPlaceholderData;
  const barActions: BulkAction[] = actions.map((action) => ({
    id: action,
    label: t(`admin.bulk.${action}`),
    tone: action === 'delete' ? 'danger' : 'neutral',
    onClick: () => start(action),
  }));
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Page dense>
      <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">
        {t('admin.queue.title')}
      </h1>

      {canSeeArchive ? <QueueTabs tab={tab} counts={data?.counts} /> : null}

      <form
        className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters((current) => ({ ...current, phone: phoneDraft.trim() }));
        }}
      >
        <Field id="filter-status" label={t('admin.queue.filterStatus')}>
          <Select
            id="filter-status"
            value={filters.status}
            onChange={(event) =>
              setFilters((current) => ({
                ...current,
                status: event.target.value as RequestStatus | '',
              }))
            }
          >
            <option value="">{t('admin.queue.filterAll')}</option>
            {REQUEST_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`request.status.${status}`)}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="filter-phone" label={t('admin.queue.filterPhone')}>
          <TextInput
            id="filter-phone"
            type="tel"
            value={phoneDraft}
            onChange={(event) => setPhoneDraft(event.target.value)}
          />
        </Field>

        <Field id="filter-sort" label={t('admin.queue.sort')}>
          <Select
            id="filter-sort"
            value={filters.sort}
            onChange={(event) =>
              setFilters((current) => ({
                ...current,
                sort: event.target.value as Filters['sort'],
              }))
            }
          >
            <option value="createdAt:desc">{t('admin.queue.sortNewest')}</option>
            <option value="createdAt:asc">{t('admin.queue.sortOldest')}</option>
          </Select>
        </Field>

        <div className="flex items-end gap-2">
          <Button type="submit">{t('admin.queue.apply')}</Button>
          <Button type="button" variant="secondary" onClick={resetFilters}>
            {t('admin.queue.reset')}
          </Button>
        </div>
      </form>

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
            {t('admin.queue.total', { count: total })}
          </p>

          {shownResult ? (
            <BulkResultAlert
              ref={resultRef}
              view={shownResult.view}
              labelOf={labelOf}
              retryDisabled={busy}
              onRetry={() => start(shownResult.action)}
              onClose={() => setResult(null)}
            />
          ) : null}

          {selectable && items.length > 0 ? (
            <SelectionBanner
              state={selection.bannerState}
              pageCount={items.length}
              total={total}
              limit={BULK_MAX_BY_FILTER}
              allSelectedLabel={t('admin.selection.allMatchingSelected', { total })}
              disabled={busy}
              onSelectAll={selection.selectAllMatching}
              onSelectPage={selection.selectPageOnly}
            />
          ) : null}

          {items.length === 0 ? (
            filtersActive ? (
              <EmptyState
                title={t('admin.list.emptyFiltered')}
                action={
                  <Button type="button" variant="secondary" onClick={resetFilters}>
                    {t('admin.list.resetFilters')}
                  </Button>
                }
              />
            ) : tab === 'archive' ? (
              <EmptyState
                title={t('admin.queue.emptyArchive')}
                body={t('admin.queue.emptyArchiveHint')}
              />
            ) : (
              <EmptyState
                title={t('admin.queue.emptyActive')}
                body={t('admin.queue.emptyActiveHint')}
              />
            )
          ) : narrow ? (
            <QueueCards
              items={items}
              tab={tab}
              selectable={selectable}
              selection={selection}
              failedIds={failedIds}
              busy={listBusy}
              disabled={busy || listBusy}
              rowLink={rowLink}
              language={i18n.language}
            />
          ) : (
            <QueueTable
              items={items}
              tab={tab}
              selectable={selectable}
              selection={selection}
              failedIds={failedIds}
              busy={listBusy}
              disabled={busy || listBusy}
              rowLink={rowLink}
              language={i18n.language}
            />
          )}

          {selectable ? (
            <BulkActionBar
              count={selection.count}
              allMatching={selection.mode === 'all'}
              actions={barActions}
              pendingId={pendingAction}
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
                {t('admin.queue.page', { page: data.page })}
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={data.page * data.pageSize >= data.total}
                onClick={() => setPage(page + 1)}
              >
                {t('common.next')}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}

      {dialog ? (
        <RequestsConfirm
          action={dialog.action}
          selection={dialog.selection}
          {...(dialog.openNumbers ? { openNumbers: dialog.openNumbers } : {})}
          submit={(body) =>
            dialog.action === 'delete' ? adminApi.bulkDelete(body) : adminApi.bulkArchive(body)
          }
          onDone={(report) => handleReport(report, dialog.action)}
          onFailed={() => void refreshList()}
          onCancel={() => setDialog(null)}
        />
      ) : null}
    </Page>
  );
}

/* --------------------------------- вкладки --------------------------------- */

/**
 * Вкладки как навигация по адресу (`?tab=archive`), а не виджет вкладок:
 * «назад» и обновление страницы работают сами (К-П2.2). Число в пилюле:
 * вся вкладка без фильтров; строка «Всего заявок» ниже: с фильтрами.
 */
function QueueTabs({
  tab,
  counts,
}: {
  tab: Tab;
  counts: { active: number; archive: number | null } | undefined;
}): JSX.Element {
  const { t } = useTranslation();
  const tabs: Array<{ id: Tab; to: string; count: number | null | undefined }> = [
    { id: 'active', to: '/admin', count: counts?.active },
    { id: 'archive', to: '/admin?tab=archive', count: counts?.archive },
  ];
  return (
    <nav aria-label={t('admin.queue.tabs.label')} className="queue-tabs mt-4">
      {tabs.map((item) => (
        <Link
          key={item.id}
          to={item.to}
          className="tab-link"
          aria-current={tab === item.id ? 'page' : undefined}
        >
          <span>{t(`admin.queue.tabs.${item.id}`)}</span>
          {typeof item.count === 'number' ? (
            <span className="tab-count tnum">{item.count}</span>
          ) : (
            <span className="tab-count tab-count-empty" aria-hidden="true" />
          )}
        </Link>
      ))}
    </nav>
  );
}

/* ------------------------------ таблица и карточки ------------------------------ */

interface ListProps {
  items: AdminQueueItem[];
  tab: Tab;
  selectable: boolean;
  selection: ReturnType<typeof useRowSelection>;
  failedIds: ReadonlySet<string>;
  busy: boolean;
  disabled: boolean;
  rowLink: ReturnType<typeof useRowLink>;
  language: string;
}

function QueueTable({
  items,
  tab,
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
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.number')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.status')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.client')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.phone')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.estimate')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.files')}</th>
            <th className="px-3 py-2 font-medium">{t('admin.queue.columns.createdAt')}</th>
            {tab === 'archive' ? (
              <th className="px-3 py-2 font-medium">{t('admin.queue.columns.archivedAt')}</th>
            ) : null}
          </tr>
        </thead>
        <tbody aria-busy={busy ? 'true' : undefined} className={busy ? 'list-busy' : undefined}>
          {items.map((item) => {
            const selected = selectable && selection.isSelected(item.id);
            return (
              <tr
                key={item.id}
                className="data-row border-b border-ink-100 last:border-b-0"
                data-selected={selected ? 'true' : undefined}
                {...rowLink(`/admin/requests/${item.id}`)}
              >
                {selectable ? (
                  <td className="w-14 px-1 py-1 text-center">
                    <RowCheckbox
                      checked={selected}
                      disabled={disabled}
                      label={t('admin.selection.selectRow', { number: item.number })}
                      onChange={() => selection.toggle(item.id)}
                    />
                  </td>
                ) : null}
                <td className="tnum px-3 py-2">
                  <Link
                    to={`/admin/requests/${item.id}`}
                    className="row-link touch-target inline-flex items-center text-accent-600 underline"
                    aria-label={t('admin.queue.openRow', { number: item.number })}
                  >
                    {item.number}
                  </Link>
                  {failedIds.has(item.id) ? (
                    <span className="block text-xs text-danger-600">
                      {t('admin.bulk.failedMark')}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2">
                  <StatusBadge status={item.status} label={t(`request.status.${item.status}`)} />
                </td>
                <td className="px-3 py-2">
                  <span className="block max-w-[16rem] truncate">{item.client.fullName}</span>
                  {item.duplicatePhoneCount > 1 ? (
                    <span className="text-xs text-amber-700">
                      {t('admin.queue.duplicates', { count: item.duplicatePhoneCount })}
                    </span>
                  ) : null}
                </td>
                <td className="tnum whitespace-nowrap px-3 py-2">{item.client.phone}</td>
                <td className="px-3 py-2">
                  <Estimate item={item} />
                </td>
                <td className="tnum px-3 py-2">{item.filesCount}</td>
                <td className="tnum whitespace-nowrap px-3 py-2">
                  {formatDate(item.createdAt, language)}
                </td>
                {tab === 'archive' ? (
                  <td className="px-3 py-2">
                    <span className="tnum block whitespace-nowrap text-ink-800">
                      {formatDate(item.archivedAt, language)}
                    </span>
                    {item.archivedBy ? (
                      <span className="block text-xs text-ink-600">{item.archivedBy.fullName}</span>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Estimate({ item }: { item: AdminQueueItem }): JSX.Element {
  const { t } = useTranslation();
  return item.estimateSummary ? (
    <span className="tnum">
      <Money value={item.estimateSummary.amountMin} /> -{' '}
      <Money value={item.estimateSummary.amountMax} />
    </span>
  ) : (
    <span className="text-amber-700">{t('result.designer.badge')}</span>
  );
}

/** Телефон: карточка на запись, тап по любой её части открывает заявку. */
function QueueCards({
  items,
  tab,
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
        {items.map((item) => {
          const selected = selectable && selection.isSelected(item.id);
          return (
            <li
              key={item.id}
              className="data-card"
              data-selectable={selectable ? 'true' : undefined}
              data-selected={selected ? 'true' : undefined}
              {...rowLink(`/admin/requests/${item.id}`)}
            >
              {selectable ? (
                <RowCheckbox
                  checked={selected}
                  disabled={disabled}
                  label={t('admin.selection.selectRow', { number: item.number })}
                  onChange={() => selection.toggle(item.id)}
                />
              ) : null}
              <div className="min-w-0">
                <div className="flex min-h-11 items-center justify-between gap-3">
                  <Link
                    to={`/admin/requests/${item.id}`}
                    className="row-link touch-target tnum inline-flex items-center font-semibold text-accent-500 underline"
                    aria-label={t('admin.queue.openRow', { number: item.number })}
                  >
                    {t('admin.bulk.requestLabel', { number: item.number })}
                  </Link>
                  <span className="tnum whitespace-nowrap text-sm text-ink-600">
                    {formatDate(item.createdAt, language)}
                  </span>
                </div>
                {failedIds.has(item.id) ? (
                  <p className="text-xs text-danger-600">{t('admin.bulk.failedMark')}</p>
                ) : null}
                <div className="mt-1">
                  <StatusBadge
                    status={item.status}
                    label={t(`request.status.${item.status}`)}
                    wrap
                  />
                </div>
                <p className="mt-1 text-sm text-ink-800">{item.client.fullName}</p>
                {item.duplicatePhoneCount > 1 ? (
                  <p className="text-xs text-amber-700">
                    {t('admin.queue.duplicates', { count: item.duplicatePhoneCount })}
                  </p>
                ) : null}
                <p className="tnum mt-1 text-sm">{item.client.phone}</p>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <Estimate item={item} />
                  <span className="text-ink-600">
                    {t('admin.queue.filesCount', { count: item.filesCount })}
                  </span>
                </div>
                {tab === 'archive' && item.archivedAt ? (
                  <p className="mt-1 text-xs text-ink-600">
                    {item.archivedBy
                      ? t('admin.queue.archivedSince', {
                          date: formatDate(item.archivedAt, language),
                          name: item.archivedBy.fullName,
                        })
                      : t('admin.queue.archivedSinceNoName', {
                          date: formatDate(item.archivedAt, language),
                        })}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
