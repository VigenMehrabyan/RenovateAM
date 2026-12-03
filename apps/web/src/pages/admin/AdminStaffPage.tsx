import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Alert, Button, ButtonLink, EmptyState, Page, Spinner } from '@/components/ui';
import { useMediaQuery } from '@/features/admin-bulk/use-media-query';
import { useRowLink } from '@/features/admin-bulk/use-row-link';
import { useAuth, useCan } from '@/features/auth/auth-context';
import { StaffDialogs } from '@/features/staff/StaffDialogs';
import {
  MailFailedAlert,
  StaffStatusHint,
  StaffStatusPill,
  YouPill,
} from '@/features/staff/StaffParts';
import { STAFF_LIST_KEY, staffStatus, useStaffActions } from '@/features/staff/use-staff';
import type { MailFailedVariant, StaffActions } from '@/features/staff/use-staff';
import { staffApi } from '@/lib/api';
import type { StaffMember } from '@/lib/api-types';
import { formatArmenianPhone } from '@/lib/format';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';

/**
 * Узкое окно: карточки до 1280 px, таблица от 1280 px (дизайн §2.2, решение
 * ведущего). Запрос через `max-width`: без `matchMedia` (jsdom) таблица.
 */
export const STAFF_CARDS_QUERY = '(max-width: 1279.98px)';

/** Состояние, с которым сюда переходит форма создания. */
export interface StaffListLocationState {
  mailFailed?: { id: string; variant: MailFailedVariant };
}

interface MailNotice {
  variant: MailFailedVariant;
  again: boolean;
}

/**
 * Раздел «Сотрудники» (дизайн 2026-12-admin-users §2). Только владелец: маршрут
 * закрыт правом `staff.read`, запрос списка тоже. Что можно сделать со
 * строкой, решает сервер (`member.can`), сайт правил «себя» и «владельца» не
 * дублирует.
 */
export function AdminStaffPage(): JSX.Element {
  const { t } = useTranslation();
  const can = useCan();
  const { reload } = useAuth();
  const toMessage = useErrorMessage();
  const location = useLocation();
  const navigate = useNavigate();
  const cards = useMediaQuery(STAFF_CARDS_QUERY);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const allowed = can('staff.read');

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: STAFF_LIST_KEY,
    queryFn: () => staffApi.list(),
    enabled: allowed,
  });

  // Права отняли, пока экран открыт: профиль перечитывается, маршрут сам
  // покажет «Нет доступа» (дизайн §2.6).
  useEffect(() => {
    if (error instanceof ApiError && error.code === 'FORBIDDEN') void reload();
  }, [error, reload]);

  /** Блоки «Письмо не отправлено»: вид и повторный отказ по id сотрудника. */
  const [notices, setNotices] = useState<Record<string, MailNotice>>(() => {
    const incoming = (location.state as StaffListLocationState | null)?.mailFailed;
    return incoming ? { [incoming.id]: { variant: incoming.variant, again: false } } : {};
  });
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [focusNotice, setFocusNotice] = useState<string | null>(
    () => (location.state as StaffListLocationState | null)?.mailFailed?.id ?? null,
  );

  // Признак из перехода одноразовый: «назад» и обновление его не повторяют.
  useEffect(() => {
    if ((location.state as StaffListLocationState | null)?.mailFailed) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate]);

  const onMailFailed = useCallback((member: StaffMember, variant: MailFailedVariant) => {
    setNotices((current) => ({
      ...current,
      [member.id]: { variant, again: current[member.id] !== undefined && variant === 'afterReset' },
    }));
    setDismissed((current) => {
      const next = new Set(current);
      next.delete(member.id);
      return next;
    });
    setFocusNotice(member.id);
  }, []);

  const actions = useStaffActions({
    onGone: () => headingRef.current?.focus(),
    onDeleted: () => headingRef.current?.focus(),
    onMailFailed,
  });

  const items = data?.items ?? [];
  const others = items.filter((member) => !member.isSelf);
  const failed = items.filter(
    (member) => staffStatus(member) === 'MAIL_FAILED' && !dismissed.has(member.id),
  );
  const listBusy = isFetching && !isLoading;

  const resend = async (member: StaffMember): Promise<void> => {
    const outcome = await actions.resend(member);
    if (outcome === 'failed') {
      setNotices((current) => ({
        ...current,
        [member.id]: { variant: current[member.id]?.variant ?? 'stored', again: true },
      }));
    }
  };

  return (
    <Page dense>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold">
          {t('admin.staff.title')}
        </h1>
        {can('staff.create') ? (
          <ButtonLink to="/admin/staff/new" className="w-full sm:w-auto">
            {t('admin.staff.add')}
          </ButtonLink>
        ) : null}
      </div>
      <p className="mt-2 max-w-prose text-sm text-ink-600">{t('admin.staff.lead')}</p>

      {failed.map((member) => {
        const notice = notices[member.id];
        return (
          <MailFailedAlert
            key={member.id}
            member={member}
            variant={notice?.variant ?? 'stored'}
            again={notice?.again ?? false}
            pending={actions.pending}
            showEditLink
            focusOnMount={focusNotice === member.id}
            onResend={() => void resend(member)}
            onClose={() => setDismissed((current) => new Set(current).add(member.id))}
          />
        );
      })}

      {isLoading || !allowed ? <Spinner label={t('common.loading')} /> : null}

      {error ? (
        <div className="mt-5">
          <Alert tone="danger" title={t('errors.title')}>
            {toMessage(error)}
          </Alert>
          <Button type="button" variant="secondary" className="mt-3" onClick={() => void refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : null}

      {data ? (
        <>
          {items.length > 0 ? (
            cards ? (
              <StaffCards items={items} busy={listBusy} actions={actions} />
            ) : (
              <StaffTable items={items} busy={listBusy} actions={actions} />
            )
          ) : null}
          {others.length === 0 ? (
            <EmptyState title={t('admin.staff.emptyTitle')} body={t('admin.staff.emptyBody')} />
          ) : null}
          <StaffDialogs
            actions={actions}
            assignableRoles={data.assignableRoles}
            ttlHours={data.tempPasswordTtlHours}
          />
        </>
      ) : null}
    </Page>
  );
}

interface ListProps {
  items: StaffMember[];
  busy: boolean;
  actions: StaffActions;
}

/** Имя: единственная ссылка строки. У чужого владельца не ссылка: открывать нечего. */
function NameCell({ member }: { member: StaffMember }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {member.can.edit ? (
        <Link
          to={`/admin/staff/${member.id}`}
          className="row-link touch-target inline-flex items-center break-words font-medium text-accent-500 underline underline-offset-4"
          aria-label={t('admin.staff.openRow', { name: member.fullName })}
        >
          <span className="user-text">{member.fullName}</span>
        </Link>
      ) : (
        <span className="user-text inline-flex min-h-11 items-center font-medium text-ink-800">
          {member.fullName}
        </span>
      )}
      {member.isSelf ? <YouPill /> : null}
    </div>
  );
}

/** Кнопки строки: только то, что разрешил сервер (`member.can`) и права владельца. */
function RowActions({
  member,
  actions,
  className,
}: {
  member: StaffMember;
  actions: StaffActions;
  className: string;
}): JSX.Element | null {
  const { t } = useTranslation();
  const can = useCan();
  const reset = member.can.resetPassword && can('staff.password.reset');
  const remove = member.can.delete && can('staff.delete');
  if (!reset && !remove) return null;
  const busy = actions.dialog !== null;
  return (
    <div className={className}>
      {reset ? (
        <Button
          type="button"
          variant="secondary"
          className="btn-row w-full"
          disabled={busy}
          aria-label={t('admin.staff.actions.newPasswordFor', { name: member.fullName })}
          onClick={() => actions.open({ kind: 'password', member })}
        >
          {t('admin.staff.actions.newPassword')}
        </Button>
      ) : null}
      {remove ? (
        <Button
          type="button"
          variant="danger"
          className="btn-row w-full"
          disabled={busy}
          aria-label={t('admin.staff.actions.deleteFor', { name: member.fullName })}
          onClick={() => actions.open({ kind: 'delete', member })}
        >
          {t('admin.staff.actions.delete')}
        </Button>
      ) : null}
    </div>
  );
}

function StaffTable({ items, busy, actions }: ListProps): JSX.Element {
  const { t } = useTranslation();
  const rowLink = useRowLink();
  return (
    <div className="mt-4 border border-ink-200 bg-white">
      <table className="data-table w-full border-collapse text-sm" data-testid="staff-table">
        <thead>
          <tr className="border-b border-ink-200 text-left text-xs uppercase tracking-wide text-ink-500">
            <th className="px-3 py-2 font-medium">{t('admin.staff.columns.person')}</th>
            <th className="w-36 px-3 py-2 font-medium">{t('admin.staff.columns.phone')}</th>
            <th className="w-40 px-3 py-2 font-medium">{t('admin.staff.columns.role')}</th>
            <th className="w-52 px-3 py-2 font-medium">{t('admin.staff.columns.status')}</th>
            <th className="px-3 py-2 text-right font-medium">{t('admin.staff.columns.actions')}</th>
          </tr>
        </thead>
        <tbody aria-busy={busy ? 'true' : undefined} className={busy ? 'list-busy' : undefined}>
          {items.map((member) => (
            <tr
              key={member.id}
              className={`${member.can.edit ? 'data-row' : 'data-row-static'} border-b border-ink-100 last:border-b-0`}
              {...(member.can.edit ? rowLink(`/admin/staff/${member.id}`) : {})}
            >
              <td className="px-3 py-2 align-top">
                <NameCell member={member} />
                <p className="email-text text-sm text-ink-600">{member.email}</p>
              </td>
              <td className="tnum whitespace-nowrap px-3 py-2 align-top text-ink-800">
                <span className="inline-flex min-h-11 items-center">
                  {formatArmenianPhone(member.phone)}
                </span>
              </td>
              <td className="px-3 py-2 align-top text-ink-800">
                <span className="inline-flex min-h-11 items-center">
                  {t(`admin.staff.roles.${member.role}`)}
                </span>
              </td>
              <td className="px-3 py-3 align-top">
                <StaffStatusPill member={member} />
                <StaffStatusHint member={member} className="mt-1" />
              </td>
              <td className="px-3 py-2 text-right align-top">
                <RowActions
                  member={member}
                  actions={actions}
                  className="inline-grid gap-2 whitespace-nowrap [grid-template-columns:repeat(2,1fr)]"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StaffCards({ items, busy, actions }: ListProps): JSX.Element {
  const { t } = useTranslation();
  const rowLink = useRowLink();
  return (
    <ul
      className={`mt-4 grid gap-3 md:grid-cols-2 ${busy ? 'list-busy' : ''}`}
      aria-busy={busy ? 'true' : undefined}
      data-testid="staff-cards"
    >
      {items.map((member) => (
        <li
          key={member.id}
          className={`data-card ${member.can.edit ? '' : 'data-row-static'}`}
          {...(member.can.edit ? rowLink(`/admin/staff/${member.id}`) : {})}
        >
          <div className="min-w-0">
            <NameCell member={member} />
            <p className="email-text mt-1 text-sm text-ink-600">{member.email}</p>
            <p className="tnum mt-1 text-sm text-ink-800">{formatArmenianPhone(member.phone)}</p>
            <p className="mt-1 text-sm text-ink-600">{t(`admin.staff.roles.${member.role}`)}</p>
            <div className="mt-2">
              <StaffStatusPill member={member} />
              <StaffStatusHint member={member} className="mt-1" />
            </div>
            <RowActions
              member={member}
              actions={actions}
              className="mt-3 grid grid-cols-2 gap-3 border-t border-ink-200 pt-3"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
