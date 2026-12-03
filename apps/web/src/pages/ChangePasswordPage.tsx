import { useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/toast';
import {
  Alert,
  Button,
  Field,
  Page,
  PageTitle,
  PasswordInput,
  PasswordRules,
  describedBy,
} from '@/components/ui';
import { isStaff, mustChangePassword, useAuth } from '@/features/auth/auth-context';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';
import { changePasswordSchema } from '@/lib/validation';
import type { ChangePasswordValues } from '@/lib/validation';

type FieldName = keyof ChangePasswordValues;

/** Куда вернуться после смены: только в админку (дизайн §6.8). */
function returnPath(from: string | undefined, staff: boolean): string {
  if (from && from.startsWith('/admin')) return from;
  return staff ? '/admin' : '/cabinet';
}

/**
 * Обязательная смена временного пароля (дизайн 2026-12-admin-users §6,
 * К-Б.6, К-Б.12). Экран только для обязательной смены: без признака
 * временного пароля уводит в админку или кабинет.
 *
 * Пароли живут в полях формы и в одном запросе: не в кеше запросов, не в
 * адресе и не в хранилище браузера.
 */
export function ChangePasswordPage(): JSX.Element {
  const { t } = useTranslation();
  const { user, changePassword, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const toMessage = useErrorMessage();
  const [formError, setFormError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  /** Пароль уже сменён: переход делает обработчик, а не охранник ниже. */
  const done = useRef(false);

  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;

  const {
    register,
    handleSubmit,
    watch,
    setError,
    setValue,
    formState: { errors },
  } = useForm<ChangePasswordValues>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '', newPasswordConfirm: '' },
  });

  if (!done.current && user && !mustChangePassword(user)) {
    return <Navigate to={isStaff(user) ? '/admin' : '/cabinet'} replace />;
  }

  const onSubmit = handleSubmit(
    async (values) => {
      if (lock.current) return;
      lock.current = true;
      setPending(true);
      setFormError(null);
      try {
        const updated = await changePassword(values.currentPassword, values.newPassword);
        done.current = true;
        toast.show({ tone: 'success', text: t('toast.passwordChanged') });
        navigate(returnPath(from, isStaff(updated)), { replace: true });
      } catch (caught) {
        if (caught instanceof ApiError) {
          if (caught.code === 'TEMP_PASSWORD_EXPIRED') {
            setExpired(true);
            return;
          }
          if (caught.code === 'CURRENT_PASSWORD_WRONG') {
            setValue('currentPassword', '');
            setError(
              'currentPassword',
              { type: 'server', message: 'errors.CURRENT_PASSWORD_WRONG' },
              { shouldFocus: true },
            );
            return;
          }
          if (caught.code === 'PASSWORD_SAME_AS_CURRENT') {
            setError(
              'newPassword',
              { type: 'server', message: 'errors.PASSWORD_SAME_AS_CURRENT' },
              { shouldFocus: true },
            );
            return;
          }
          if (caught.code === 'VALIDATION_FAILED') {
            const fields = caught.details
              .map((detail) => detail.field)
              .filter((field): field is 'currentPassword' | 'newPassword' =>
                ['currentPassword', 'newPassword'].includes(field),
              );
            if (fields.length > 0) {
              fields.forEach((field, index) => {
                setError(
                  field,
                  {
                    type: 'server',
                    message:
                      field === 'newPassword'
                        ? 'auth.validation.passwordWeak'
                        : 'auth.validation.passwordRequired',
                  },
                  { shouldFocus: index === 0 },
                );
              });
              return;
            }
          }
        }
        setFormError(toMessage(caught));
      } finally {
        lock.current = false;
        setPending(false);
      }
    },
    () => setAttempted(true),
  );

  const fieldError = (name: FieldName): string | undefined => {
    const message = errors[name]?.message;
    return message ? t(message) : undefined;
  };

  const leave = async (to: string): Promise<void> => {
    await logout();
    navigate(to, { replace: true });
  };

  const newPassword = watch('newPassword');
  const newError = fieldError('newPassword');

  return (
    <Page width="form" className="auth-page">
      <PageTitle>{t('auth.changePassword.title')}</PageTitle>

      {expired ? (
        <>
          <Alert tone="warning" className="mt-4" title={t('auth.changePassword.expiredTitle')}>
            {t('auth.changePassword.expiredText')}
          </Alert>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:inline-grid">
            <Button type="button" className="sm:min-w-[9rem]" onClick={() => void leave('/forgot')}>
              {t('auth.changePassword.restore')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="sm:min-w-[9rem]"
              onClick={() => void leave('/')}
            >
              {t('nav.logout')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2 max-w-prose text-sm text-ink-600">{t('auth.changePassword.lead')}</p>
          {user ? <SignedInAs email={user.email} /> : null}

          {from ? (
            <Alert tone="info" className="mt-4">
              {t('auth.changePassword.redirectNotice')}
            </Alert>
          ) : null}

          {formError ? (
            <Alert tone="danger" className="mt-4" title={t('errors.title')}>
              {formError}
            </Alert>
          ) : null}

          <form onSubmit={onSubmit} noValidate className="mt-5 grid gap-4">
            {/* Логин для менеджера паролей: без него новый пароль сохраняется
                без привязки к почте (дизайн §6.2). */}
            <input
              type="email"
              autoComplete="username"
              value={user?.email ?? ''}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
            />

            <Field
              id="currentPassword"
              label={t('auth.changePassword.current')}
              error={fieldError('currentPassword')}
            >
              <PasswordInput
                id="currentPassword"
                autoComplete="current-password"
                showLabel={t('auth.fields.passwordShow')}
                hideLabel={t('auth.fields.passwordHide')}
                aria-invalid={Boolean(fieldError('currentPassword'))}
                aria-describedby={describedBy(
                  'currentPassword',
                  undefined,
                  fieldError('currentPassword'),
                )}
                {...register('currentPassword')}
              />
            </Field>

            <div>
              <Field id="newPassword" label={t('auth.changePassword.new')} error={newError}>
                <PasswordInput
                  id="newPassword"
                  autoComplete="new-password"
                  showLabel={t('auth.fields.passwordShow')}
                  hideLabel={t('auth.fields.passwordHide')}
                  aria-invalid={Boolean(newError)}
                  aria-describedby={
                    newError ? 'newPassword-rules newPassword-error' : 'newPassword-rules'
                  }
                  {...register('newPassword')}
                />
              </Field>
              <PasswordRules id="newPassword-rules" value={newPassword} attempted={attempted} />
            </div>

            <Field
              id="newPasswordConfirm"
              label={t('auth.changePassword.confirm')}
              error={fieldError('newPasswordConfirm')}
            >
              <PasswordInput
                id="newPasswordConfirm"
                autoComplete="new-password"
                showLabel={t('auth.fields.passwordShow')}
                hideLabel={t('auth.fields.passwordHide')}
                aria-invalid={Boolean(fieldError('newPasswordConfirm'))}
                aria-describedby={describedBy(
                  'newPasswordConfirm',
                  undefined,
                  fieldError('newPasswordConfirm'),
                )}
                {...register('newPasswordConfirm')}
              />
            </Field>

            <Button
              type="submit"
              disabled={pending}
              aria-busy={pending ? 'true' : undefined}
              onClick={() => setAttempted(true)}
            >
              {pending ? t('common.saving') : t('auth.changePassword.submit')}
            </Button>
          </form>
        </>
      )}
    </Page>
  );
}

/** «Вы вошли как ...»: почта выделена и одна может рваться где угодно. */
function SignedInAs({ email }: { email: string }): JSX.Element {
  const { t } = useTranslation();
  const marker = '\u0000';
  const [before = '', after = ''] = t('auth.changePassword.signedInAs', { email: marker }).split(
    marker,
  );
  return (
    <p className="mt-1 text-sm text-ink-600">
      {before}
      <span className="email-text font-medium text-ink-800">{email}</span>
      {after}
    </p>
  );
}
