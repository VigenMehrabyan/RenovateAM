import { useTranslation } from 'react-i18next';
import { Link, Route, Routes } from 'react-router-dom';
import { Layout } from '@/components/Layout';
import { Page, PageTitle } from '@/components/ui';
import { RequireAuth, RequireStaff } from '@/components/guards';
import { CabinetPage } from '@/pages/CabinetPage';
import { CabinetRequestPage } from '@/pages/CabinetRequestPage';
import { EstimatePage } from '@/pages/EstimatePage';
import { ForgotPasswordPage } from '@/pages/ForgotPasswordPage';
import { LandingPage } from '@/pages/LandingPage';
import { LoginPage } from '@/pages/LoginPage';
import { NewRequestPage } from '@/pages/NewRequestPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { VerifyEmailPage } from '@/pages/VerifyEmailPage';
import { AdminChatPage } from '@/pages/admin/AdminChatPage';
import { AdminChatSessionPage } from '@/pages/admin/AdminChatSessionPage';
import { AdminQueuePage } from '@/pages/admin/AdminQueuePage';
import { AdminRatesPage } from '@/pages/admin/AdminRatesPage';
import { AdminRequestPage } from '@/pages/admin/AdminRequestPage';

function NotFoundPage(): JSX.Element {
  const { t } = useTranslation();
  return (
    <Page width="prose">
      <PageTitle>{t('notFound.title')}</PageTitle>
      <p className="mt-3 text-ink-600">{t('notFound.text')}</p>
      <Link
        to="/"
        className="touch-target mt-4 inline-flex items-center text-accent-500 underline underline-offset-4"
      >
        {t('notFound.home')}
      </Link>
    </Page>
  );
}

export function App(): JSX.Element {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<LandingPage />} />
        <Route path="/estimate" element={<EstimatePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/verify" element={<VerifyEmailPage />} />
        <Route path="/forgot" element={<ForgotPasswordPage />} />
        <Route path="/reset" element={<ResetPasswordPage />} />

        <Route element={<RequireAuth />}>
          <Route path="/cabinet" element={<CabinetPage />} />
          <Route path="/cabinet/requests/:id" element={<CabinetRequestPage />} />
          <Route path="/requests/new" element={<NewRequestPage />} />
        </Route>

        <Route element={<RequireStaff />}>
          <Route path="/admin" element={<AdminQueuePage />} />
          <Route path="/admin/requests/:id" element={<AdminRequestPage />} />
          <Route path="/admin/rates" element={<AdminRatesPage />} />
          <Route path="/admin/chat" element={<AdminChatPage />} />
          <Route path="/admin/chat/:id" element={<AdminChatSessionPage />} />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
