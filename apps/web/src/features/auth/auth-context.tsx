/**
 * Сессия пользователя. Access-токен держится в памяти модуля `http`,
 * при монтировании приложения делается «тихий» `/auth/refresh`:
 * после перезагрузки страницы вкладка восстанавливает сессию из httpOnly-cookie.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authApi } from '@/lib/api';
import type { AuthUser, Permission } from '@/lib/api-types';
import {
  clearSession,
  refreshAccessToken,
  setPasswordChangeRequiredHandler,
  setSessionLostHandler,
} from '@/lib/http';

export interface AuthContextValue {
  user: AuthUser | null;
  status: 'loading' | 'authenticated' | 'anonymous';
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  /** Перечитывает профиль — например, после подтверждения e-mail. */
  reload: () => Promise<void>;
  /**
   * Смена своего пароля (`POST /auth/change-password`). Сервер выдаёт новую
   * пару токенов без признака временного пароля: человек остаётся внутри,
   * повторный вход не нужен (К-Б.9). Пароли дальше этого вызова не живут.
   */
  changePassword: (currentPassword: string, newPassword: string) => Promise<AuthUser>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  initialUser = null,
  skipBootstrap = false,
}: {
  children: ReactNode;
  /** Только для тестов: подставить готовую сессию. */
  initialUser?: AuthUser | null;
  skipBootstrap?: boolean;
}): JSX.Element {
  const [user, setUser] = useState<AuthUser | null>(initialUser);
  const [status, setStatus] = useState<AuthContextValue['status']>(
    skipBootstrap ? (initialUser ? 'authenticated' : 'anonymous') : 'loading',
  );
  const queryClient = useQueryClient();
  const hadSession = useRef(initialUser !== null);

  /**
   * Закрывает сессию локально. Кеш здесь **не** чистится: очистка синхронно,
   * до перерисовки, оставляла бы наблюдателей `useQuery` включёнными, и первая
   * же перерисовка экрана с чужими данными заводила бы запрос заново — кеш
   * наполнялся бы обратно. Чистит эффект ниже, когда дерево уже анонимно.
   */
  const dropSession = useCallback(() => {
    clearSession();
    setUser(null);
    setStatus('anonymous');
  }, []);

  /**
   * Вторая линия обороны: сброс кеша на переходе «был пользователь → нет».
   * Эффект выполняется после коммита, то есть когда защищённые экраны уже
   * размонтированы, а уцелевшие запросы к данным пользователя выключены своим
   * `enabled` (первая линия — см. `enabled` в CabinetPage и админских экранах).
   * Поэтому очистка не может спровоцировать перезапрос ни при каком порядке
   * планирования обновлений.
   */
  useEffect(() => {
    if (user) {
      hadSession.current = true;
      return;
    }
    if (!hadSession.current) return;
    hadSession.current = false;
    queryClient.clear();
  }, [user, queryClient]);

  useEffect(() => {
    setSessionLostHandler(() => {
      clearSession();
      setUser(null);
      setStatus('anonymous');
    });
    return () => setSessionLostHandler(null);
  }, []);

  useEffect(() => {
    if (skipBootstrap) return;
    let cancelled = false;

    void (async () => {
      const token = await refreshAccessToken();
      if (cancelled) return;
      if (!token) {
        setStatus('anonymous');
        return;
      }
      try {
        const me = await authApi.me();
        if (cancelled) return;
        setUser(me);
        setStatus('authenticated');
      } catch {
        if (!cancelled) setStatus('anonymous');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [skipBootstrap]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await authApi.login(email, password);
      // На этот момент пользователя ещё нет, значит все запросы к его данным
      // выключены — очистка безопасна и не может быть тут же отменена ответом
      // «старого» запроса.
      queryClient.clear();
      setUser(result.user);
      setStatus('authenticated');
      return result.user;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      /* сессию всё равно закрываем локально */
    }
    dropSession();
  }, [dropSession]);

  const reload = useCallback(async () => {
    try {
      const me = await authApi.me();
      setUser(me);
      setStatus('authenticated');
    } catch {
      dropSession();
    }
  }, [dropSession]);

  /**
   * `403 PASSWORD_CHANGE_REQUIRED` на любом запросе: признак выставили, пока
   * экран был открыт. Профиль перечитывается, и охранник маршрутов уводит на
   * смену пароля (план 2026-12-admin-users, Р-10).
   */
  useEffect(() => {
    setPasswordChangeRequiredHandler(() => {
      void reload();
    });
    return () => setPasswordChangeRequiredHandler(null);
  }, [reload]);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    const result = await authApi.changePassword(currentPassword, newPassword);
    setUser(result.user);
    setStatus('authenticated');
    return result.user;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, status, login, logout, reload, changePassword }),
    [user, status, login, logout, reload, changePassword],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

/**
 * Есть ли у пользователя право. Единственное место на сайте, где решается
 * «показывать или нет»: сравнения с ролью (`role === 'ADMIN'`) в экранах нет,
 * иначе новая роль из матрицы прав потребовала бы переписывать проверки.
 * Права приходят с сервера (`/auth/me`, `/auth/login`); нет поля: нет прав.
 * Скрытая кнопка не защита, сервер проверяет право на каждом запросе.
 */
export function can(user: AuthUser | null | undefined, permission: Permission): boolean {
  return user?.permissions?.includes(permission) ?? false;
}

/** `can` для текущего пользователя: `const allowed = useCan(); allowed('requests.delete')`. */
export function useCan(): (permission: Permission) => boolean {
  const { user } = useAuth();
  return useCallback((permission: Permission) => can(user, permission), [user]);
}

/** Пароль временный: до смены открыт только экран смены пароля (К-Б.6). */
export function mustChangePassword(user: AuthUser | null | undefined): boolean {
  return user?.mustChangePassword === true;
}

/** Сотрудник: тот, кому открыт вход в админку (MVP §3). */
export function isStaff(user: AuthUser | null): boolean {
  return can(user, 'admin.access');
}
