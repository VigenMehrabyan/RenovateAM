import type { ReactElement, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@/i18n';
import { AuthProvider } from '@/features/auth/auth-context';
import type { AuthUser, Permission, UserRole } from '@/lib/api-types';

/** Все права контракта (§3.1): SUPER_ADMIN (владелец) получает их все. */
export const ALL_PERMISSIONS: readonly Permission[] = [
  'admin.access',
  'requests.read_all',
  'requests.status.change',
  'requests.status.change_any',
  'requests.comment',
  'quotes.upload',
  'quotes.download',
  'requests.archive.view',
  'requests.archive',
  'requests.restore',
  'requests.delete',
  'chat.leads.read',
  'chat.leads.handle',
  'chat.leads.delete',
  'pricing.rates.read',
  'pricing.rates.write',
  'users.read',
  'files.download_any',
  'staff.read',
  'staff.create',
  'staff.update',
  'staff.password.reset',
  'staff.role.change',
  'staff.delete',
];

/** Права только владельца (план 2026-12-admin-users, Р-1): у ADMIN их нет. */
export const SUPER_ADMIN_ONLY: readonly Permission[] = [
  'pricing.rates.read',
  'pricing.rates.write',
  'staff.read',
  'staff.create',
  'staff.update',
  'staff.password.reset',
  'staff.role.change',
  'staff.delete',
];

/**
 * Права по роли ровно как в контракте (§3.1, план 2026-12-admin-users Р-1). На сайте этой таблицы нет и
 * быть не должно: права присылает сервер. Здесь она только затем, чтобы
 * тестовый пользователь получил тот же набор, что дал бы `/auth/me`.
 */
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  CLIENT: [],
  ESTIMATOR: [
    'admin.access',
    'requests.read_all',
    'requests.status.change',
    'requests.comment',
    'quotes.upload',
    'quotes.download',
    'chat.leads.read',
    'chat.leads.handle',
    'files.download_any',
  ],
  ADMIN: ALL_PERMISSIONS.filter((permission) => !SUPER_ADMIN_ONLY.includes(permission)),
  SUPER_ADMIN: ALL_PERMISSIONS,
};

export function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  const role = overrides.role ?? 'CLIENT';
  return {
    id: 'u1',
    fullName: 'Արամ Պետրոսյան',
    email: 'aram@example.am',
    role,
    locale: 'RU',
    emailVerified: true,
    permissions: ROLE_PERMISSIONS[role],
    ...overrides,
  };
}

export function renderWithProviders(
  ui: ReactElement,
  options: { user?: AuthUser | null; route?: string } = {},
): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });

  const wrapper = ({ children }: { children: ReactNode }): JSX.Element => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[options.route ?? '/']}>
          <AuthProvider initialUser={options.user ?? null} skipBootstrap>
            {children}
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>
  );

  return render(ui, { wrapper });
}

/**
 * Вариант в группе кнопок-переключателей калькулятора по его значению.
 *
 * Выбор из двух вариантов сделан радиокнопками в `fieldset` с `legend`:
 * группа ищется по роли и имени, как её объявляет программа чтения экрана.
 */
export function radioOf(group: string, value: string): HTMLInputElement {
  const fieldset = screen.getByRole('group', { name: group });
  const input = fieldset.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
  if (!input) throw new Error(`в группе «${group}» нет варианта ${value}`);
  return input;
}
