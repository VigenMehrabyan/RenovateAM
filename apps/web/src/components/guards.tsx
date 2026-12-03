/**
 * Защита маршрутов. Неавторизованного отправляем на вход и запоминаем, куда
 * он шёл; клиента в админку не пускаем (MVP §3). Проверка неподтверждённого
 * e-mail живёт не здесь: кабинет ему доступен, блокируется только отправка
 * заявки (US-2) — за это отвечает баннер на самом экране.
 *
 * Временный пароль (план 2026-12-admin-users, К-Б.6): пока он не сменён,
 * любой защищённый маршрут уводит на `/change-password`. Признак проверяется
 * раньше прав: сотрудник с временным паролем видит экран смены, а не «Нет
 * доступа».
 */
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { can, isStaff, mustChangePassword, useAuth } from '@/features/auth/auth-context';
import type { Permission } from '@/lib/api-types';
import { usePageTitleOverride } from './page-title';
import { NotFoundState, Page, Spinner } from './ui';

export const CHANGE_PASSWORD_PATH = '/change-password';

function Loading(): JSX.Element {
  const { t } = useTranslation();
  return (
    <Page>
      <Spinner label={t('common.loading')} />
    </Page>
  );
}

/** Уход на смену пароля: адрес заменяется, «назад» не вернёт на закрытую страницу. */
function ToChangePassword(): JSX.Element {
  const location = useLocation();
  return <Navigate to={CHANGE_PASSWORD_PATH} replace state={{ from: location }} />;
}

export function RequireAuth(): JSX.Element {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <Loading />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location }} />;
  if (mustChangePassword(user) && location.pathname !== CHANGE_PASSWORD_PATH) {
    return <ToChangePassword />;
  }
  return <Outlet />;
}

export function RequireStaff(): JSX.Element {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <Loading />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location }} />;
  if (mustChangePassword(user)) return <ToChangePassword />;
  if (!isStaff(user)) return <Navigate to="/cabinet" replace />;
  return <Outlet />;
}

/** «Нет доступа» на том же адресе: обновление и «назад» ведут себя честно. */
export function ForbiddenScreen(): JSX.Element {
  const { t } = useTranslation();
  usePageTitleOverride('forbidden');
  return (
    <NotFoundState
      title={t('forbidden.title')}
      body={t('forbidden.body')}
      backTo="/admin"
      backLabel={t('forbidden.back')}
    />
  );
}

/**
 * Раздел по праву, а не по роли (К-А.1, К-З.4). Вкладывается в
 * `RequireStaff`: вход и временный пароль уже проверены. Без права экран
 * «Нет доступа» со ссылкой в очередь, а не пустая страница и не редирект.
 */
export function RequirePermission({ perm }: { perm: Permission }): JSX.Element {
  const { user } = useAuth();
  if (!can(user, perm)) return <ForbiddenScreen />;
  return <Outlet />;
}
