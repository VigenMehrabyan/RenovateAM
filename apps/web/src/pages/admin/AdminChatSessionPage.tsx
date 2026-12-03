import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '@/components/toast';
import { Alert, Button, DataRow, NotFoundState, Page, Section, Spinner } from '@/components/ui';
import { LeadsConfirm } from '@/features/admin-bulk/LeadsConfirm';
import { isStaff, useAuth, useCan } from '@/features/auth/auth-context';
import { adminChatApi } from '@/features/chat/api';
import type { AdminChatSessionView, ChatAnswerSource } from '@/features/chat/types';
import type { BulkReport } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';

/** Разговора нет: удалён или ссылка неверна (К-П4.8). */
function isGone(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === 'NOT_FOUND' || error.code === 'CHAT_SESSION_NOT_FOUND')
  );
}

/**
 * Пометка источника ответа бота (docs/CHAT.md §8.4). Заказчику важно видеть,
 * что именно сказал ИИ, поэтому ответ модели выделен акцентом, забракованный
 * ответ модели — цветом предупреждения, ответ из базы знаний — нейтрально.
 * Пары цветов проверены на контраст в `test/contrast.test.ts`.
 */
const SOURCE_TONE: Record<ChatAnswerSource, string> = {
  MODEL: 'border-accent-200 bg-accent-50 text-accent-700',
  MODEL_FAILED: 'border-amber-100 bg-amber-50 text-amber-700',
  KEYWORDS: 'border-ink-200 bg-ink-50 text-ink-600',
};

/**
 * Разговор целиком и кнопка «Обработан» (docs/CHAT.md §5.2, §7.4).
 *
 * Строение то же, что у карточки заявки (`AdminRequestPage`): ссылка назад,
 * заголовок, карточка параметров на `DataRow` и лента ниже. Отметка
 * «обработан» необратима — повторный вызов на сервере идемпотентен,
 * поэтому кнопка просто исчезает, а не превращается в переключатель.
 */
export function AdminChatSessionPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const { user } = useAuth();
  const can = useCan();
  const toMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const allowed = isStaff(user);
  const queryKey = ['admin', 'chat', 'session', id];

  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () => adminChatApi.session(id),
    enabled: allowed && Boolean(id),
    retry: (count, caught) => !isGone(caught) && count < 1,
  });

  const markHandled = useMutation({
    mutationFn: () => adminChatApi.markHandled(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'chat', 'sessions'] });
    },
  });

  if (isLoading || !allowed) return <Spinner label={t('common.loading')} />;
  if (isGone(error) || (!error && !data)) {
    return (
      <NotFoundState
        title={t('admin.chat.session.notFoundTitle')}
        body={t('admin.chat.session.notFoundBody')}
        backTo="/admin/chat"
        backLabel={t('admin.chat.session.back')}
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

  return (
    <Page dense className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="flex min-w-0 flex-col gap-8">
        <div>
          <Link
            to="/admin/chat"
            className="touch-target inline-flex items-center text-sm text-accent-600 underline"
          >
            {t('admin.chat.session.back')}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold" tabIndex={-1}>
              {t('admin.chat.session.title')}
            </h1>
            {data.handled ? (
              <span className="inline-flex items-center whitespace-nowrap rounded-full border border-success-100 bg-success-50 px-3 py-1 text-sm font-medium text-success-600">
                {t('admin.chat.handledFlag')}
              </span>
            ) : null}
          </div>
          {data.handoffRequested ? (
            <Alert tone="warning" className="mt-4">
              {t('admin.chat.session.handoffRequested')}
            </Alert>
          ) : null}
          {data.name === null && data.phone === null ? (
            <Alert tone="info" className="mt-4">
              {t('admin.chat.session.noContacts')}
            </Alert>
          ) : null}
        </div>

        <Section title={t('admin.chat.session.conversationTitle')}>
          {data.messages.length === 0 ? (
            <p className="text-sm text-ink-500">{t('admin.chat.session.empty')}</p>
          ) : (
            <ol className="space-y-3">
              {data.messages.map((message) => (
                <li key={message.id} className="surface p-4">
                  <p className="flex flex-wrap items-baseline gap-x-3 text-xs text-ink-500">
                    <span className="font-medium text-ink-700">
                      {message.role === 'VISITOR'
                        ? t('admin.chat.session.visitor')
                        : t('admin.chat.session.bot')}
                    </span>
                    <span className="tnum">{formatDateTime(message.createdAt, i18n.language)}</span>
                    {message.entryId ? <span className="tnum">{message.entryId}</span> : null}
                    {message.role === 'BOT' && message.answerSource ? (
                      <span
                        className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-medium ${SOURCE_TONE[message.answerSource]}`}
                      >
                        {t(`admin.chat.session.source.${message.answerSource}`)}
                      </span>
                    ) : null}
                  </p>
                  <p className="user-text mt-2 text-sm text-ink-800">{message.text}</p>
                </li>
              ))}
            </ol>
          )}
        </Section>
      </div>

      <aside className="flex min-w-0 flex-col gap-6">
        <Section title={t('admin.chat.session.contactsTitle')}>
          <dl className="surface p-4">
            <DataRow label={t('admin.chat.columns.name')} value={data.name ?? t('common.notSet')} />
            <DataRow
              label={t('admin.chat.columns.phone')}
              value={
                data.phone ? (
                  <a className="tnum underline" href={`tel:${data.phone}`}>
                    {data.phone}
                  </a>
                ) : (
                  t('common.notSet')
                )
              }
            />
            <DataRow
              label={t('admin.chat.columns.email')}
              value={
                data.email ? (
                  <a className="underline" href={`mailto:${data.email}`}>
                    {data.email}
                  </a>
                ) : (
                  t('common.notSet')
                )
              }
            />
            <DataRow label={t('admin.chat.session.locale')} value={data.locale} />
            <DataRow
              label={t('admin.chat.session.startedAt')}
              value={<span className="tnum">{formatDateTime(data.createdAt, i18n.language)}</span>}
            />
            <DataRow
              label={t('admin.chat.session.lastMessageAt')}
              value={
                <span className="tnum">{formatDateTime(data.lastMessageAt, i18n.language)}</span>
              }
            />
            <DataRow
              label={t('admin.chat.session.pageUrl')}
              value={data.pageUrl ?? t('common.notSet')}
            />
          </dl>

          {markHandled.error ? (
            <Alert tone="danger" className="mt-4" title={t('errors.title')}>
              {toMessage(markHandled.error)}
            </Alert>
          ) : null}

          {data.handled ? (
            <Alert tone="success" className="mt-4">
              {t('admin.chat.session.marked')}
            </Alert>
          ) : can('chat.leads.handle') ? (
            <Button
              type="button"
              className="mt-4 w-full"
              disabled={markHandled.isPending}
              onClick={() => markHandled.mutate()}
            >
              {markHandled.isPending ? t('common.saving') : t('admin.chat.session.markHandled')}
            </Button>
          ) : null}

          {can('chat.leads.delete') ? <DeleteLead session={data} /> : null}
        </Section>
      </aside>
    </Page>
  );
}

/**
 * «Удалить разговор» (указания дизайнера §4.3, К-П4.6). Переписка и контакты
 * удаляются навсегда; после успеха переход в список и уведомление.
 */
function DeleteLead({ session }: { session: AdminChatSessionView }): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const done = (report: BulkReport): void => {
    setOpen(false);
    const item = report.items[0];
    if (item?.result === 'FAILED') {
      toast.show({ tone: 'error', text: t(`admin.bulk.reason.${item.code ?? 'INTERNAL_ERROR'}`) });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['admin', 'chat', 'sessions'] });
    navigate('/admin/chat');
    queryClient.removeQueries({ queryKey: ['admin', 'chat', 'session', session.id] });
    toast.show({ tone: 'success', text: t('toast.leadDeleted') });
  };

  return (
    <div className="mt-4 border-t border-ink-200 pt-4">
      <Button type="button" variant="danger" className="w-full" onClick={() => setOpen(true)}>
        {t('admin.chat.session.delete')}
      </Button>
      <p className="mt-2 text-xs text-ink-600">{t('admin.chat.session.deleteHint')}</p>
      {open ? (
        <LeadsConfirm
          selection={{ kind: 'ids', ids: [session.id] }}
          single={{ handled: session.handled, handoffRequested: session.handoffRequested }}
          submit={(body) => adminChatApi.bulkDelete(body)}
          onDone={done}
          onCancel={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
