import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useToast } from '@/components/toast';
import { Alert, Button, NotFoundState, Page, Spinner } from '@/components/ui';
import { useAuth, useCan } from '@/features/auth/auth-context';
import { StaffDialogs } from '@/features/staff/StaffDialogs';
import { StaffForm } from '@/features/staff/StaffForm';
import { MailFailedAlert, StaffStatusPill, YouPill } from '@/features/staff/StaffParts';
import {
  STAFF_KEY,
  STAFF_LIST_KEY,
  putStaff,
  staffItemKey,
  staffStatus,
  useStaffActions,
} from '@/features/staff/use-staff';
import type { MailFailedVariant } from '@/features/staff/use-staff';
import { staffApi } from '@/lib/api';
import type { CreateStaffBody, StaffMember, UpdateStaffBody } from '@/lib/api-types';
import { formatDate, formatDateTime } from '@/lib/format';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';
import type { StaffListLocationState } from './AdminStaffPage';

function BackToList(): JSX.Element {
  const { t } = useTranslation();
  return (
    <Link
      to="/admin/staff"
      className="touch-target inline-flex items-center text-sm text-accent-600 underline underline-offset-4"
    >
      {t('admin.staff.back')}
    </Link>
  );
}

/**
 * Новый сотрудник (дизайн §3, §3.4). Пароль генерирует сервер и отправляет
 * письмом самому сотруднику; здесь его нет ни в ответе, ни на экране.
 */
export function AdminStaffNewPage(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const can = useCan();
  const toMessage = useErrorMessage();

  // Роли для поля «Роль» приходят с сервера в ответе списка (К-А.5).
  const { data, error, refetch } = useQuery({
    queryKey: STAFF_LIST_KEY,
    queryFn: () => staffApi.list(),
    enabled: can('staff.create'),
  });

  const onCreate = async (body: CreateStaffBody): Promise<void> => {
    const result = await staffApi.create(body);
    putStaff(queryClient, result.staff);
    void queryClient.invalidateQueries({ queryKey: STAFF_LIST_KEY });
    if (result.passwordEmailSent) {
      toast.show({
        tone: 'success',
        text: t('toast.staffCreated', { name: result.staff.fullName, email: result.staff.email }),
      });
      navigate('/admin/staff');
      return;
    }
    // Письмо не принято: вместо тоста постоянный блок над списком (дизайн §3.4).
    const state: StaffListLocationState = {
      mailFailed: { id: result.staff.id, variant: 'afterCreate' },
    };
    navigate('/admin/staff', { state });
  };

  return (
    <Page dense>
      <BackToList />
      <h1 tabIndex={-1} className="mt-2 text-2xl font-semibold">
        {t('admin.staff.newTitle')}
      </h1>
      {error ? (
        <div className="mt-5 max-w-xl">
          <Alert tone="danger" title={t('errors.title')}>
            {toMessage(error)}
          </Alert>
          <Button type="button" variant="secondary" className="mt-3" onClick={() => void refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : null}
      {data ? (
        <div className="mt-5">
          <StaffForm
            mode="create"
            assignableRoles={data.assignableRoles}
            ttlHours={data.tempPasswordTtlHours}
            onCreate={onCreate}
          />
        </div>
      ) : error ? null : (
        <Spinner label={t('common.loading')} />
      )}
    </Page>
  );
}

/**
 * Карточка сотрудника по прямой ссылке (дизайн §3, дополнение ведущего п.1):
 * грузится сама (`GET /admin/staff/:id`), поэтому переживает обновление.
 */
export function AdminStaffCardPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const can = useCan();
  const { reload } = useAuth();
  const toMessage = useErrorMessage();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: staffItemKey(id),
    queryFn: () => staffApi.byId(id),
    enabled: can('staff.read') && id !== '',
  });

  useEffect(() => {
    if (error instanceof ApiError && error.code === 'FORBIDDEN') void reload();
  }, [error, reload]);

  const [notice, setNotice] = useState<{ variant: MailFailedVariant; again: boolean } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [focusNotice, setFocusNotice] = useState(false);

  const onMailFailed = useCallback((_member: StaffMember, variant: MailFailedVariant) => {
    setNotice((current) => ({ variant, again: current !== null }));
    setDismissed(false);
    setFocusNotice(true);
  }, []);

  const toList = useCallback(() => navigate('/admin/staff'), [navigate]);
  const actions = useStaffActions({ onGone: toList, onDeleted: toList, onMailFailed });

  const onUpdate = async (body: UpdateStaffBody): Promise<StaffMember | null> => {
    try {
      const result = await staffApi.update(id, body);
      putStaff(queryClient, result.staff);
      void queryClient.invalidateQueries({ queryKey: STAFF_KEY });
      toast.show({ tone: 'success', text: t('toast.staffSaved') });
      return result.staff;
    } catch (caught) {
      // Сотрудника удалили, пока карточка была открыта (дизайн §3.7).
      if (caught instanceof ApiError && caught.code === 'NOT_FOUND') {
        void queryClient.invalidateQueries({ queryKey: staffItemKey(id) });
        return null;
      }
      if (caught instanceof ApiError && caught.code === 'FORBIDDEN') void reload();
      throw caught;
    }
  };

  if (
    error instanceof ApiError &&
    (error.code === 'NOT_FOUND' || error.code === 'MALFORMED_REQUEST')
  ) {
    return (
      <NotFoundState
        title={t('admin.staff.notFoundTitle')}
        body={t('admin.staff.notFoundBody')}
        backTo="/admin/staff"
        backLabel={t('admin.staff.back')}
      />
    );
  }

  if (isLoading || (!data && !error)) {
    return (
      <Page dense>
        <BackToList />
        <Spinner label={t('common.loading')} />
      </Page>
    );
  }

  if (!data) {
    return (
      <Page dense>
        <BackToList />
        <div className="mt-5 max-w-xl">
          <Alert tone="danger" title={t('errors.title')}>
            {toMessage(error)}
          </Alert>
          <Button type="button" variant="secondary" className="mt-3" onClick={() => void refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      </Page>
    );
  }

  const member = data.staff;
  const status = staffStatus(member);
  const expires = formatDateTime(member.tempPasswordExpiresAt, i18n.language);
  const canReset = member.can.resetPassword && can('staff.password.reset');
  const canDelete = member.can.delete && can('staff.delete');
  const canChangeRole =
    member.can.changeRole &&
    can('staff.role.change') &&
    data.assignableRoles.some((role) => role !== member.role);
  const showMailFailed = status === 'MAIL_FAILED' && !dismissed;

  return (
    <Page dense>
      <BackToList />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 ref={headingRef} tabIndex={-1} className="user-text text-2xl font-semibold">
          {member.fullName}
        </h1>
        {member.isSelf ? <YouPill /> : <StaffStatusPill member={member} />}
      </div>
      <p className="mt-1 text-sm text-ink-600">
        {t('admin.staff.addedOn', { date: formatDate(member.createdAt, i18n.language) })}
      </p>

      {status === 'PENDING' && !member.isSelf ? (
        <Alert tone="neutral" className="mt-4 max-w-xl">
          {t('admin.staff.pendingNote', { date: expires })}
        </Alert>
      ) : null}
      {status === 'EXPIRED' && !member.isSelf ? (
        <Alert tone="warning" className="mt-4 max-w-xl">
          {t('admin.staff.expiredNote', { date: expires })}
          {canReset ? (
            <div className="mt-3">
              <Button
                type="button"
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => actions.open({ kind: 'password', member })}
              >
                {t('admin.staff.sendNewPassword')}
              </Button>
            </div>
          ) : null}
        </Alert>
      ) : null}
      {showMailFailed ? (
        <div className="max-w-xl">
          <MailFailedAlert
            member={member}
            variant={notice?.variant ?? 'stored'}
            again={notice?.again ?? false}
            pending={actions.pending}
            showEditLink={false}
            focusOnMount={focusNotice}
            onResend={() => {
              void actions.resend(member).then((outcome) => {
                if (outcome === 'failed') {
                  setNotice((current) => ({ variant: current?.variant ?? 'stored', again: true }));
                }
              });
            }}
            onClose={() => setDismissed(true)}
          />
        </div>
      ) : null}

      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div>
          {member.can.edit ? (
            <StaffForm
              key={member.id}
              mode="edit"
              member={member}
              canChangeRole={canChangeRole}
              onChangeRole={() => actions.open({ kind: 'role', member })}
              onUpdate={onUpdate}
            />
          ) : (
            <LockedOwner member={member} />
          )}
        </div>

        {member.isSelf ? (
          <p className="text-sm text-ink-600">{t('admin.staff.ownPasswordNote')}</p>
        ) : canReset || canDelete ? (
          <aside className="surface self-start p-4" aria-labelledby="staff-access">
            <h2 id="staff-access" className="eyebrow">
              {t('admin.staff.access')}
            </h2>
            {canReset ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-3 w-full"
                  onClick={() => actions.open({ kind: 'password', member })}
                >
                  {t('admin.staff.sendNewPassword')}
                </Button>
                <p className="mt-2 text-xs text-ink-600">{t('admin.staff.sendNewPasswordHint')}</p>
              </>
            ) : null}
            {canDelete ? (
              <div className={canReset ? 'mt-4 border-t border-ink-200 pt-4' : 'mt-3'}>
                <Button
                  type="button"
                  variant="danger"
                  className="w-full"
                  onClick={() => actions.open({ kind: 'delete', member })}
                >
                  {t('admin.staff.deleteEmployee')}
                </Button>
                <p className="mt-2 text-xs text-ink-600">{t('admin.staff.deleteHint')}</p>
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>

      <StaffDialogs
        actions={actions}
        assignableRoles={data.assignableRoles}
        ttlHours={data.tempPasswordTtlHours}
      />
    </Page>
  );
}

/** Чужой владелец по прямой ссылке: данные без формы и без действий (дизайн §3.4). */
function LockedOwner({ member }: { member: StaffMember }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid max-w-xl gap-4">
      <div>
        <p className="field-label">{t('admin.staff.fields.email')}</p>
        <p className="email-text py-1 text-base text-ink-800">{member.email}</p>
      </div>
      <div>
        <p className="field-label">{t('admin.staff.fields.role')}</p>
        <p className="py-1 text-base text-ink-800">{t(`admin.staff.roles.${member.role}`)}</p>
      </div>
      <Alert tone="neutral">{t('admin.staff.ownerLocked')}</Alert>
    </div>
  );
}
