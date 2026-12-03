import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Field,
  Page,
  PageTitle,
  PasswordInput,
  TextInput,
  describedBy,
} from '@/components/ui';
import { isStaff, mustChangePassword, useAuth } from '@/features/auth/auth-context';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';
import { loginSchema } from '@/lib/validation';
import type { LoginValues } from '@/lib/validation';

export function LoginPage(): JSX.Element {
  const { t } = useTranslation();
  const { login, user, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toMessage = useErrorMessage();
  const [formError, setFormError] = useState<string | null>(null);
  /** Верный временный пароль, но срок вышел (К-Б.5): не ошибка ввода, а что делать. */
  const [tempExpired, setTempExpired] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) });

  const from = (location.state as { from?: { pathname?: string } } | null)?.from;

  if (status === 'authenticated' && user) {
    // Временный пароль: сначала смена, адрес «откуда» едет дальше (дизайн §6.1).
    if (mustChangePassword(user)) {
      return <Navigate to="/change-password" replace state={from ? { from } : null} />;
    }
    return <Navigate to={from?.pathname ?? (isStaff(user) ? '/admin' : '/cabinet')} replace />;
  }

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    setTempExpired(false);
    try {
      const authenticated = await login(values.email, values.password);
      if (mustChangePassword(authenticated)) {
        navigate('/change-password', { replace: true, state: from ? { from } : null });
        return;
      }
      navigate(from?.pathname ?? (isStaff(authenticated) ? '/admin' : '/cabinet'), {
        replace: true,
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'TEMP_PASSWORD_EXPIRED') {
        setTempExpired(true);
        return;
      }
      setFormError(toMessage(error));
    }
  });

  const emailError = errors.email?.message ? t(errors.email.message) : undefined;
  const passwordError = errors.password?.message ? t(errors.password.message) : undefined;

  return (
    <Page width="form" className="auth-page">
      <PageTitle>{t('auth.login.title')}</PageTitle>

      {formError ? (
        <Alert tone="danger" className="mt-4" title={t('errors.title')}>
          {formError}
        </Alert>
      ) : null}

      {tempExpired ? (
        <Alert tone="warning" className="mt-4" title={t('auth.changePassword.expiredTitle')}>
          {t('auth.changePassword.expiredText')}{' '}
          <Link
            to="/forgot"
            className="touch-target inline-flex items-center underline underline-offset-4"
          >
            {t('auth.changePassword.restore')}
          </Link>
        </Alert>
      ) : null}

      <form onSubmit={onSubmit} noValidate className="mt-5 grid gap-4">
        <Field id="email" label={t('auth.fields.email')} error={emailError}>
          <TextInput
            id="email"
            type="email"
            autoComplete="email"
            aria-invalid={Boolean(emailError)}
            aria-describedby={describedBy('email', undefined, emailError)}
            {...register('email')}
          />
        </Field>

        <Field id="password" label={t('auth.fields.password')} error={passwordError}>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            showLabel={t('auth.fields.passwordShow')}
            hideLabel={t('auth.fields.passwordHide')}
            aria-invalid={Boolean(passwordError)}
            aria-describedby={describedBy('password', undefined, passwordError)}
            {...register('password')}
          />
        </Field>

        {/* Ссылка внутри формы, рядом с полем пароля: человек вспоминает о ней
            именно здесь, а не прочитав всю страницу до конца. */}
        <Link
          to="/forgot"
          className="touch-target -mt-1 inline-flex items-center self-start text-sm text-accent-500 underline underline-offset-4"
        >
          {t('auth.login.forgotLink')}
        </Link>

        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? t('common.sending') : t('auth.login.submit')}
        </Button>
      </form>

      <p className="mt-5 text-sm text-ink-600">
        {t('auth.login.noAccount')}{' '}
        <Link
          to="/register"
          className="touch-target inline-flex min-w-[44px] items-center justify-center text-accent-500 underline underline-offset-4"
        >
          {t('auth.login.registerLink')}
        </Link>
      </p>
    </Page>
  );
}
