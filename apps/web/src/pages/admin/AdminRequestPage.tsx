import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '@/components/toast';
import {
  Alert,
  Button,
  DataRow,
  Field,
  Money,
  NotFoundState,
  Page,
  Section,
  Select,
  Spinner,
  StatusBadge,
  TextArea,
  TextInput,
} from '@/components/ui';
import { RequestsConfirm } from '@/features/admin-bulk/RequestsConfirm';
import { isStaff, useAuth, useCan } from '@/features/auth/auth-context';
import { DiscussionPanel } from '@/features/discussion/DiscussionPanel';
import { adminApi, filesApi } from '@/lib/api';
import { openSignedUrl } from '@/lib/download';
import { OPEN_STATUSES, REQUEST_STATUSES, STAFF_TRANSITIONS } from '@/lib/api-types';
import type { BulkReport, RequestResponse, RequestStatus } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';

/** Заявки нет: удалена или (у сметчика) ушла в архив. Повторять запрос бессмысленно. */
export function isGone(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.code === 'NOT_FOUND');
}

/** Карточка заявки: параметры, контакты, файлы, смета и журнал — на одном экране. */
export function AdminRequestPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const { user } = useAuth();
  const toMessage = useErrorMessage();
  /** Не сотрудник — карточка не запрашивается вовсе, даже на кадр до редиректа. */
  const allowed = isStaff(user);

  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'request', id],
    queryFn: () => adminApi.request(id),
    enabled: allowed && Boolean(id),
    retry: (count, caught) => !isGone(caught) && count < 1,
  });

  if (isLoading || !allowed) return <Spinner label={t('common.loading')} />;
  if (isGone(error) || (!error && !data)) {
    return (
      <NotFoundState
        title={t('admin.request.notFoundTitle')}
        body={t('admin.request.notFoundBody')}
        backTo="/admin"
        backLabel={t('admin.request.back')}
      />
    );
  }
  if (error) {
    return (
      <Alert tone="danger" title={t('errors.title')}>
        {toMessage(error)}
      </Alert>
    );
  }
  if (!data) return <Spinner label={t('common.loading')} />;
  const archived = Boolean(data.archivedAt);

  /**
   * Порядок блоков рабочей колонки задаётся `order`, а не разметкой.
   * На широком экране лента обсуждения идёт первой — сметчик отвечает оттуда
   * же, где читает. На узком она уходит вниз: сначала параметры и смета,
   * ради которых карточку и открывают, потом переписка.
   */
  return (
    <Page dense className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="flex min-w-0 flex-col gap-8">
        <div className="lg:order-1">
          <Link
            to={archived ? '/admin?tab=archive' : '/admin'}
            className="touch-target inline-flex items-center text-sm text-accent-600 underline"
          >
            {t('admin.request.back')}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold" tabIndex={-1}>
              {t('admin.request.title', { number: data.number })}
            </h1>
            <StatusBadge status={data.status} label={t(`request.status.${data.status}`)} />
          </div>

          {archived ? <ArchivedNotice request={data} /> : null}

          {/*
            Тот же текст, что и в кабинете: его написал клиент при создании
            заявки. Без подписи сметчик принимал его за запись коллеги.
          */}
          {data.comment ? (
            <Alert tone="info" className="mt-4" title={t('cabinet.clientCommentTitle')}>
              <p className="user-text">{data.comment}</p>
            </Alert>
          ) : null}
        </div>

        <div className="order-last lg:order-2">
          <DiscussionPanel request={data} queryKey={['admin', 'request', id]} />
        </div>

        <Section title={t('admin.request.paramsTitle')} className="lg:order-3">
          {data.estimate ? (
            <dl className="surface p-4">
              <DataRow label={t('cabinet.addressLabel')} value={data.address} />
              <DataRow
                label={t('calculator.area')}
                value={
                  <span className="tnum">
                    {data.estimate.areaSqm} {t('common.sqm')}
                  </span>
                }
              />
              <DataRow
                label={t('calculator.objectType')}
                value={t(`calculator.objectTypeOptions.${data.estimate.objectType}`)}
              />
              <DataRow
                label={t('calculator.workScope')}
                value={t(`calculator.workScopeOptions.${data.estimate.workScope}`)}
              />
              <DataRow
                label={t('calculator.finishPackage')}
                value={t(`calculator.finishPackageOptions.${data.estimate.finishPackage}`)}
              />
              <DataRow
                label={t('calculator.condition')}
                value={t(`calculator.conditionOptions.${data.estimate.condition}`)}
              />
              <DataRow
                label={t('calculator.ceilingHeight')}
                value={t(`calculator.ceilingHeightOptions.${data.estimate.ceilingHeight}`)}
              />
              <DataRow
                label={t('result.rangeLabel')}
                value={
                  data.estimate.amountMin !== null && data.estimate.amountMax !== null ? (
                    // Каждая сумма не рвётся сама по себе (`Money`), но пара
                    // «от — до» обязана переноситься: иначе на 320 px строка
                    // уезжает за правый край карточки.
                    <span className="tnum">
                      <Money value={data.estimate.amountMin} /> -{' '}
                      <Money value={data.estimate.amountMax} />
                    </span>
                  ) : (
                    <span className="text-amber-700">{t('result.designer.badge')}</span>
                  )
                }
              />
            </dl>
          ) : (
            <>
              <dl className="surface p-4">
                <DataRow label={t('cabinet.addressLabel')} value={data.address} />
              </dl>
              <p className="mt-3 text-sm text-ink-500">{t('request.new.noEstimate')}</p>
            </>
          )}
        </Section>

        <Section title={t('admin.request.filesTitle')} className="lg:order-4">
          <ul className="divide-y divide-ink-200 border-y border-ink-200">
            {data.files.length === 0 ? (
              <li className="py-2 text-sm text-ink-500">{t('request.files.empty')}</li>
            ) : null}
            {data.files.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="user-text block text-sm">{file.originalName}</span>
                  {/* Файл из переписки помечен: сметчик не ищет его по ленте. */}
                  <span className="text-xs text-ink-500">
                    {file.source === 'DISCUSSION'
                      ? t('cabinet.fileSource.DISCUSSION')
                      : file.kind === 'BTI'
                        ? t('request.files.btiTitle')
                        : t('request.files.designTitle')}
                  </span>
                </span>
                <FileDownload fileId={file.id} />
              </li>
            ))}
          </ul>
        </Section>

        <div className="lg:order-5">
          <QuoteUpload request={data} />
        </div>
        <div className="lg:order-6">
          {/* Ключ по статусу: после смены выбор и комментарий начинаются заново. */}
          <StatusChange key={data.status} request={data} />
        </div>

        {data.decision ? (
          <Section title={t('admin.request.decisionTitle')} className="lg:order-7">
            <Alert tone={data.decision.result === 'ACCEPTED' ? 'success' : 'danger'}>
              <p>{t(`request.status.${data.decision.result}`)}</p>
              {data.decision.reason ? (
                <p className="mt-1">{t(`cabinet.decision.reasons.${data.decision.reason}`)}</p>
              ) : null}
              {data.decision.comment ? <p className="mt-1">{data.decision.comment}</p> : null}
            </Alert>
          </Section>
        ) : null}
      </div>

      <aside className="space-y-6">
        {data.client ? (
          <div className="surface p-4">
            <h2 className="eyebrow">{t('admin.request.clientTitle')}</h2>
            <dl className="mt-2">
              <DataRow label={t('auth.fields.fullName')} value={data.client.fullName} />
              <DataRow label={t('auth.fields.email')} value={data.client.email} />
              <DataRow
                label={t('auth.fields.phone')}
                value={<span className="tnum">{data.client.phone}</span>}
              />
              <DataRow label={t('admin.request.clientAddress')} value={data.client.address} />
            </dl>
          </div>
        ) : null}

        <div className="surface p-4">
          <h2 className="eyebrow">{t('admin.request.logTitle')}</h2>
          <ol className="mt-3 space-y-3">
            {(data.statusLog ?? []).map((entry) => (
              <li key={entry.id} className="border-l-2 border-ink-200 pl-3 text-sm">
                <p>
                  {entry.fromStatus
                    ? t('cabinet.historyEntry', {
                        from: t(`request.status.${entry.fromStatus}`),
                        to: t(`request.status.${entry.toStatus}`),
                      })
                    : t('cabinet.historyStart')}
                  {entry.manual ? (
                    <>
                      {' '}
                      <span className="manual-badge">{t('admin.request.log.manual')}</span>
                    </>
                  ) : null}
                </p>
                <p className="tnum text-xs text-ink-600">
                  {formatDateTime(entry.createdAt, i18n.language)}
                  {entry.actorName ? `, ${entry.actorName}` : ''}
                  {entry.actorName && entry.actorDeleted ? (
                    <span className="text-ink-500"> {t('admin.request.log.deletedActor')}</span>
                  ) : null}
                </p>
                {entry.comment ? (
                  <p className="user-text mt-1 text-xs text-ink-600">{entry.comment}</p>
                ) : null}
              </li>
            ))}
          </ol>
        </div>

        <RequestActions request={data} />
      </aside>
    </Page>
  );
}

/** Пункт отчёта по единственной заявке. `null`: сервер ответил не по контракту. */
function onlyItem(report: BulkReport): BulkReport['items'][number] | null {
  return report.items[0] ?? null;
}

/**
 * Плашка «Заявка в архиве» (указания дизайнера §3.1). Клиент архива не видит;
 * если он напишет, заявка вернётся в активные сама.
 */
function ArchivedNotice({ request }: { request: RequestResponse }): JSX.Element {
  const { t, i18n } = useTranslation();
  const can = useCan();
  const queryClient = useQueryClient();
  const toast = useToast();
  const toMessage = useErrorMessage();
  const [pending, setPending] = useState(false);
  const lock = useRef(false);

  const restore = async (): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      const report = await adminApi.bulkRestore({ ids: [request.id] });
      const item = onlyItem(report);
      if (item?.result === 'FAILED') {
        toast.show({
          tone: 'error',
          text: t(`admin.bulk.reason.${item.code ?? 'INTERNAL_ERROR'}`),
        });
      } else {
        toast.show({
          tone: 'success',
          text: t('toast.requestRestored', { number: request.number }),
        });
      }
    } catch (caught) {
      toast.show({ tone: 'error', text: toMessage(caught) ?? t('errors.UNKNOWN') });
    } finally {
      lock.current = false;
      setPending(false);
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    }
  };

  const meta = request.archivedBy
    ? t('admin.request.archivedMeta', {
        date: formatDateTime(request.archivedAt, i18n.language),
        name: request.archivedBy.fullName,
      })
    : t('admin.request.archivedMetaNoName', {
        date: formatDateTime(request.archivedAt, i18n.language),
      });

  return (
    <div
      role="status"
      className="archived-notice mt-4 rounded-xl border border-ink-200 border-l-[3px] border-l-ink-500 bg-ink-100 px-4 py-3 text-sm text-ink-800"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t('admin.request.archivedTitle')}</p>
        <p className="tnum mt-1 text-ink-600">{meta}</p>
        <p className="mt-1">{t('admin.request.archivedNote')}</p>
      </div>
      {can('requests.restore') ? (
        <Button
          type="button"
          variant="secondary"
          className="archived-notice-action"
          disabled={pending}
          aria-busy={pending ? 'true' : undefined}
          onClick={() => void restore()}
        >
          {pending ? t('admin.bulk.sending') : t('admin.request.restore')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * «Действия с заявкой» (указания дизайнера §3.2): архив и удаление навсегда.
 * Редкие и опасные действия стоят последними в правой колонке. Без прав
 * блока нет вовсе. Возврат из архива живёт в плашке под заголовком.
 */
function RequestActions({ request }: { request: RequestResponse }): JSX.Element | null {
  const { t } = useTranslation();
  const can = useCan();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const toMessage = useErrorMessage();
  const [dialog, setDialog] = useState<'archive' | 'delete' | null>(null);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const archived = Boolean(request.archivedAt);
  const canArchive = !archived && can('requests.archive');
  const canDelete = can('requests.delete');
  if (!canArchive && !canDelete) return null;

  const failed = (report: BulkReport): boolean => {
    const item = onlyItem(report);
    if (item?.result !== 'FAILED') return false;
    toast.show({ tone: 'error', text: t(`admin.bulk.reason.${item.code ?? 'INTERNAL_ERROR'}`) });
    return true;
  };

  const leave = (to: string): void => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'requests'] });
    navigate(to);
    queryClient.removeQueries({ queryKey: ['admin', 'request', request.id] });
  };

  const archivedDone = (report: BulkReport): void => {
    setDialog(null);
    if (failed(report)) return;
    leave('/admin');
    toast.show({
      tone: 'success',
      text: t('toast.requestArchived', { number: request.number }),
      action: {
        label: t('toast.undo'),
        onClick: () => {
          void adminApi
            .bulkRestore({ ids: [request.id] })
            .then(() =>
              toast.show({
                tone: 'success',
                text: t('toast.requestRestored', { number: request.number }),
              }),
            )
            .catch((caught: unknown) =>
              toast.show({ tone: 'error', text: toMessage(caught) ?? t('errors.UNKNOWN') }),
            )
            .finally(() => void queryClient.invalidateQueries({ queryKey: ['admin', 'requests'] }));
        },
      },
    });
  };

  const deletedDone = (report: BulkReport): void => {
    setDialog(null);
    if (failed(report)) return;
    const item = onlyItem(report);
    leave(archived ? '/admin?tab=archive' : '/admin');
    toast.show({ tone: 'success', text: t('toast.requestDeleted', { number: request.number }) });
    if (item && item.filesNotDeleted > 0) {
      toast.show({
        tone: 'error',
        text: t('admin.bulk.result.storage', {
          label: t('admin.bulk.requestLabel', { number: request.number }),
          count: item.filesNotDeleted,
        }),
      });
    }
  };

  /** Архив закрытой заявки: обратим, подтверждения не нужно. */
  const archiveNow = async (): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      archivedDone(await adminApi.bulkArchive({ ids: [request.id] }));
    } catch (caught) {
      toast.show({ tone: 'error', text: toMessage(caught) ?? t('errors.UNKNOWN') });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'request', request.id] });
    } finally {
      lock.current = false;
      setPending(false);
    }
  };

  const single = {
    number: request.number,
    status: request.status,
    hasQuote: request.quote !== null,
    hasDecision: request.decision !== null,
  };

  return (
    <div className="surface p-4">
      <h2 className="eyebrow">{t('admin.request.actionsTitle')}</h2>
      {canArchive ? (
        <Button
          type="button"
          variant="secondary"
          className="mt-3 w-full"
          disabled={pending}
          aria-busy={pending ? 'true' : undefined}
          onClick={() => {
            if (OPEN_STATUSES.includes(request.status)) setDialog('archive');
            else void archiveNow();
          }}
        >
          {pending ? t('admin.bulk.sending') : t('admin.bulk.archive')}
        </Button>
      ) : null}
      {canDelete ? (
        <div className={canArchive ? 'mt-4 border-t border-ink-200 pt-4' : 'mt-3'}>
          <Button
            type="button"
            variant="danger"
            className="w-full"
            disabled={pending}
            onClick={() => setDialog('delete')}
          >
            {t('admin.bulk.delete')}
          </Button>
          <p className="mt-2 text-xs text-ink-600">{t('admin.request.deleteHint')}</p>
        </div>
      ) : null}

      {dialog ? (
        <RequestsConfirm
          action={dialog}
          selection={{ kind: 'ids', ids: [request.id] }}
          single={single}
          submit={(body) =>
            dialog === 'delete' ? adminApi.bulkDelete(body) : adminApi.bulkArchive(body)
          }
          onDone={dialog === 'delete' ? deletedDone : archivedDone}
          onCancel={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

/** Скачивание файла заявки. Отказ сервера показывается, а не теряется молча. */
function FileDownload({ fileId }: { fileId: string }): JSX.Element {
  const { t } = useTranslation();
  const toMessage = useErrorMessage();
  const [error, setError] = useState<string | null>(null);

  const open = async (): Promise<void> => {
    setError(null);
    try {
      await openSignedUrl(() => filesApi.downloadUrl(fileId));
    } catch (caught) {
      setError(toMessage(caught));
    }
  };

  return (
    <span className="shrink-0">
      <Button variant="ghost" onClick={() => void open()}>
        {t('common.download')}
      </Button>
      {error ? (
        <span className="field-error block text-right" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}

function QuoteUpload({ request }: { request: RequestResponse }): JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toMessage = useErrorMessage();
  const [file, setFile] = useState<File | null>(null);
  const [totalAmount, setTotalAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const mutation = useMutation({
    mutationFn: (payload: { file: File; totalAmount: number }) =>
      adminApi.uploadQuote(request.id, payload.file, payload.totalAmount),
    onSuccess: () => {
      setDone(true);
      setFile(null);
      setTotalAmount('');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (caught) => setError(toMessage(caught)),
  });

  const submit = (): void => {
    setError(null);
    setDone(false);
    if (!file) {
      setError(t('admin.request.quoteFileRequired'));
      return;
    }
    const amount = Number(totalAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError(t('admin.request.quoteTotalRequired'));
      return;
    }
    mutation.mutate({ file, totalAmount: amount });
  };

  return (
    <Section title={t('admin.request.quoteTitle')}>
      {request.quote ? (
        <dl className="surface mb-4 p-4">
          <DataRow
            label={t('cabinet.quoteTotal')}
            value={<Money value={request.quote.totalAmount} className="font-semibold" />}
          />
        </dl>
      ) : null}

      <div className="grid max-w-md gap-4">
        <Field id="quote-file" label={t('admin.request.quoteFile')}>
          <TextInput
            id="quote-file"
            type="file"
            accept="application/pdf,.pdf"
            className="py-1.5"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </Field>
        <Field id="quote-total" label={t('admin.request.quoteTotal')}>
          <TextInput
            id="quote-total"
            type="number"
            inputMode="numeric"
            min={1}
            value={totalAmount}
            onChange={(event) => setTotalAmount(event.target.value)}
          />
        </Field>

        {error ? (
          <Alert tone="danger" title={t('errors.title')}>
            {error}
          </Alert>
        ) : null}
        {done ? <Alert tone="success">{t('admin.request.quoteUploaded')}</Alert> : null}

        <Button type="button" disabled={mutation.isPending} onClick={submit}>
          {mutation.isPending ? t('common.sending') : t('admin.request.quoteSubmit')}
        </Button>
      </div>
    </Section>
  );
}

/** Терминальные статусы: их ставит клиент, админ может поставить и снять за него. */
const DECISION_STATUSES: readonly RequestStatus[] = ['ACCEPTED', 'REJECTED'];

/**
 * Смена статуса.
 *
 * Сметчик ходит по обычному графу (`STAFF_TRANSITIONS`), из терминального
 * статуса выхода у него нет. С правом `requests.status.change_any` (админ)
 * предлагаются все пять статусов, кроме текущего, и «Переходов нет» не
 * показывается никогда (К-П3.3).
 *
 * «Смета готова» требует загруженной сметы — условие проверяет сервер
 * (`409 QUOTE_REQUIRED`), и для админа тоже. Но узнавать об этом после
 * нажатия незачем: пока сметы нет, вариант выключен и подписан причиной.
 *
 * Комментарий виден клиенту в истории заявки (К-П3.9). Обязателен для «Нужны
 * данные» всем, а у админа ещё для «Принята», «Отклонена» и выхода из них:
 * на каком основании он решает за клиента.
 */
function StatusChange({ request }: { request: RequestResponse }): JSX.Element {
  const { t } = useTranslation();
  const can = useCan();
  const queryClient = useQueryClient();
  const toMessage = useErrorMessage();
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const anyStatus = can('requests.status.change_any');
  const graph = STAFF_TRANSITIONS[request.status];
  const available = anyStatus
    ? REQUEST_STATUSES.filter((status) => status !== request.status)
    : graph;
  const needsQuote = (status: RequestStatus): boolean =>
    status === 'QUOTE_READY' && request.quote === null;
  const blocked = available.filter(needsQuote);
  const [target, setTarget] = useState<RequestStatus | ''>(
    graph.find((status) => !needsQuote(status)) ??
      available.find((status) => !needsQuote(status)) ??
      '',
  );
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (payload: { to: RequestStatus; comment?: string }) =>
      adminApi.changeStatus(request.id, payload),
    onSuccess: () => {
      setComment('');
      void queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
    onError: (caught) => {
      setError(toMessage(caught));
      // Статус успели сменить или заявки уже нет: карточка показывает правду.
      if (
        caught instanceof ApiError &&
        (caught.code === 'INVALID_STATUS_TRANSITION' || isGone(caught))
      ) {
        void queryClient.invalidateQueries({ queryKey: ['admin', 'request', request.id] });
      }
    },
  });

  if (available.length === 0) {
    return (
      <Section title={t('admin.request.statusTitle')}>
        <p className="text-sm text-ink-500">{t('admin.request.noTransitions')}</p>
      </Section>
    );
  }

  const fromDecision = DECISION_STATUSES.includes(request.status);
  const commentRequired = (status: RequestStatus | ''): boolean =>
    status === 'NEEDS_INFO' ||
    (anyStatus && status !== '' && (DECISION_STATUSES.includes(status) || fromDecision));
  const required = commentRequired(target);

  const notes: Array<{ key: string; warning: boolean }> = [];
  if (anyStatus && target) {
    if (target === 'NEEDS_INFO') notes.push({ key: 'needsInfoEmail', warning: false });
    if (target === 'QUOTE_READY') notes.push({ key: 'quoteReadyEmail', warning: false });
    if (DECISION_STATUSES.includes(target)) notes.push({ key: 'onBehalf', warning: true });
    if (target === 'REJECTED') notes.push({ key: 'discussionCloses', warning: true });
    if (fromDecision && request.decision) notes.push({ key: 'decisionCleared', warning: true });
    if (request.status === 'REJECTED' && target !== 'REJECTED') {
      notes.push({ key: 'discussionReopens', warning: false });
    }
  }

  const submit = (): void => {
    setError(null);
    setCommentError(null);
    if (!target) return;
    if (needsQuote(target)) {
      setError(t('admin.request.quoteRequiredHint'));
      return;
    }
    if (required && !comment.trim()) {
      setCommentError(t('admin.request.commentRequiredForStatus'));
      commentRef.current?.focus();
      return;
    }
    mutation.mutate({ to: target, ...(comment.trim() ? { comment: comment.trim() } : {}) });
  };

  const commentLabel = t('admin.request.statusCommentClient');

  return (
    <Section title={t('admin.request.statusTitle')}>
      <div className="grid max-w-md gap-4">
        <Field
          id="status-target"
          label={t('admin.request.statusTarget')}
          hint={blocked.length > 0 ? t('admin.request.quoteRequiredHint') : undefined}
        >
          <Select
            id="status-target"
            value={target}
            aria-describedby={blocked.length > 0 ? 'status-target-hint' : undefined}
            onChange={(event) => {
              setTarget(event.target.value as RequestStatus);
              setCommentError(null);
            }}
          >
            {available.map((status) => (
              <option key={status} value={status} disabled={needsQuote(status)}>
                {needsQuote(status)
                  ? `${t(`request.status.${status}`)}: ${t('admin.request.quoteMissing')}`
                  : t(`request.status.${status}`)}
              </option>
            ))}
          </Select>
        </Field>

        {notes.length > 0 ? (
          <Alert tone={notes.some((note) => note.warning) ? 'warning' : 'info'}>
            <ul className={notes.length > 1 ? 'list-disc space-y-1 pl-4' : ''}>
              {notes.map((note) => (
                <li key={note.key}>{t(`admin.request.note.${note.key}`)}</li>
              ))}
            </ul>
          </Alert>
        ) : null}

        <div>
          <label className="field-label" htmlFor="status-comment">
            {commentLabel}
            {required ? (
              <span className="ml-2 text-xs font-medium text-amber-700">
                {t('admin.request.required')}
              </span>
            ) : null}
          </label>
          <TextArea
            ref={commentRef}
            id="status-comment"
            value={comment}
            aria-invalid={commentError ? 'true' : undefined}
            aria-describedby={
              commentError ? 'status-comment-error status-comment-hint' : 'status-comment-hint'
            }
            onChange={(event) => setComment(event.target.value)}
          />
          {commentError ? (
            <p className="field-error" id="status-comment-error" role="alert">
              {commentError}
            </p>
          ) : null}
          <p className="mt-1 text-sm text-ink-600" id="status-comment-hint">
            {t('admin.request.statusCommentClientHint')}
          </p>
        </div>

        {error ? (
          <Alert tone="danger" title={t('errors.title')}>
            {error}
          </Alert>
        ) : null}

        <Button type="button" disabled={mutation.isPending} onClick={submit}>
          {mutation.isPending ? t('common.saving') : t('admin.request.statusSubmit')}
        </Button>
      </div>
    </Section>
  );
}
