/**
 * Раздел «Сотрудники» (план 2026-12-admin-users, контракт §3.3): ключи кеша,
 * статус пароля, замок от двойного нажатия и действия над записью, общие для
 * списка и карточки.
 *
 * Пароля здесь нет нигде: сервер отправляет его письмом самому сотруднику, а
 * сайт видит только исход письма (`passwordEmailSent`).
 */
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/toast';
import { useAuth } from '@/features/auth/auth-context';
import { staffApi } from '@/lib/api';
import type { StaffDetailResponse, StaffListResponse, StaffMember } from '@/lib/api-types';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';

export const STAFF_KEY = ['admin', 'staff'] as const;
export const STAFF_LIST_KEY = [...STAFF_KEY, 'list'] as const;
export function staffItemKey(id: string): readonly string[] {
  return [...STAFF_KEY, 'item', id];
}

/**
 * Что показать в строке и карточке. Считается **только** из ответа сервера
 * (`passwordState` по часам сервера и `passwordEmailSent`): часы браузера у
 * владельца могут спешить, а «истёк» обязан совпадать с тем, что ответит вход
 * (решение ведущего, дизайн §12 п.1).
 *
 * `MAIL_FAILED`: пароль временный, а письмо с ним почта не приняла. Исход
 * хранит сервер, поэтому статус переживает перезагрузку страницы.
 */
export type StaffStatus = 'ACTIVE' | 'PENDING' | 'EXPIRED' | 'MAIL_FAILED';

export function staffStatus(member: StaffMember): StaffStatus {
  if (member.passwordState === 'ACTIVE') return 'ACTIVE';
  if (member.passwordEmailSent === false) return 'MAIL_FAILED';
  return member.passwordState;
}

/**
 * Синхронный замок у самого запроса: второе нажатие до перерисовки (когда
 * `disabled` ещё не появился) не отправляет второй запрос (К-А.12, К-Е.10).
 */
export function useLockedRunner(): {
  pending: boolean;
  run: <T>(task: () => Promise<T>) => Promise<{ done: true; value: T } | { done: false }>;
} {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);

  const run = useCallback(async <T>(task: () => Promise<T>) => {
    if (lock.current) return { done: false as const };
    lock.current = true;
    setPending(true);
    try {
      return { done: true as const, value: await task() };
    } finally {
      lock.current = false;
      setPending(false);
    }
  }, []);

  return { pending, run };
}

/**
 * Свежая запись в кеше списка и карточки сразу, до перезапроса: статус
 * «Письмо не отправлено» и новая строка видны без мигания.
 */
export function putStaff(queryClient: QueryClient, member: StaffMember): void {
  queryClient.setQueryData<StaffListResponse>(STAFF_LIST_KEY, (old) => {
    if (!old) return old;
    const exists = old.items.some((item) => item.id === member.id);
    return {
      ...old,
      items: exists
        ? old.items.map((item) => (item.id === member.id ? member : item))
        : [member, ...old.items],
    };
  });
  queryClient.setQueryData<StaffDetailResponse>(staffItemKey(member.id), (old) =>
    old ? { ...old, staff: member } : old,
  );
}

/** Вид блока «Письмо не отправлено»: после чего он появился. */
export type MailFailedVariant = 'afterCreate' | 'afterReset' | 'stored';

export type StaffDialog =
  | { kind: 'password'; member: StaffMember }
  | { kind: 'delete'; member: StaffMember }
  | { kind: 'role'; member: StaffMember };

export type ResendOutcome = 'sent' | 'failed' | 'error';

/**
 * Действия над записью: диалоги нового пароля, удаления и смены роли, и
 * повторная отправка из блока «Письмо не отправлено» (без диалога, дизайн
 * §4.4). Исходы по дизайну §4.3 и §5.2:
 *  - `404`: запись уже удалена, тост и перечитанный список (К-Е.10);
 *  - `403 FORBIDDEN`: права отняли, пока экран открыт: тост и перечитка
 *    профиля, маршрут сам покажет «Нет доступа»;
 *  - прочее: ошибка в диалоге, кнопки снова активны.
 */
export function useStaffActions({
  onGone,
  onDeleted,
  onMailFailed,
}: {
  onGone: () => void;
  onDeleted: (member: StaffMember) => void;
  onMailFailed: (member: StaffMember, variant: MailFailedVariant) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const toMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const { reload } = useAuth();
  const { pending, run } = useLockedRunner();
  const [dialog, setDialog] = useState<StaffDialog | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshList = useCallback(
    () => queryClient.invalidateQueries({ queryKey: STAFF_LIST_KEY }),
    [queryClient],
  );

  const open = useCallback((next: StaffDialog) => {
    setError(null);
    setDialog(next);
  }, []);

  const close = useCallback(() => {
    setError(null);
    setDialog(null);
  }, []);

  /** Общие исходы ошибок. `true`: обработано, диалог закрыт. */
  const settle = useCallback(
    (caught: unknown): boolean => {
      if (caught instanceof ApiError && caught.code === 'NOT_FOUND') {
        close();
        toast.show({ tone: 'error', text: t('toast.staffGone') });
        void refreshList();
        onGone();
        return true;
      }
      if (caught instanceof ApiError && caught.code === 'FORBIDDEN') {
        close();
        toast.show({ tone: 'error', text: toMessage(caught) ?? '' });
        void reload();
        return true;
      }
      return false;
    },
    [close, toast, t, refreshList, onGone, toMessage, reload],
  );

  const sendPassword = useCallback(
    async (member: StaffMember, variantOnFail: MailFailedVariant): Promise<ResendOutcome> => {
      const outcome = await run(() => staffApi.resetPassword(member.id));
      if (!outcome.done) return 'error';
      const result = outcome.value;
      putStaff(queryClient, result.staff);
      void refreshList();
      if (result.passwordEmailSent) {
        toast.show({
          tone: 'success',
          text: t('toast.staffPasswordSent', { email: result.staff.email }),
        });
        return 'sent';
      }
      onMailFailed(result.staff, variantOnFail);
      return 'failed';
    },
    [run, queryClient, refreshList, toast, t, onMailFailed],
  );

  const confirmPassword = useCallback(async () => {
    if (dialog?.kind !== 'password') return;
    setError(null);
    try {
      const outcome = await sendPassword(dialog.member, 'afterReset');
      if (outcome !== 'error') close();
    } catch (caught) {
      if (!settle(caught)) setError(toMessage(caught));
    }
  }, [dialog, sendPassword, close, settle, toMessage]);

  /** «Отправить заново» в блоке письма: без диалога, ошибка тостом. */
  const resend = useCallback(
    async (member: StaffMember): Promise<ResendOutcome> => {
      try {
        return await sendPassword(member, 'afterReset');
      } catch (caught) {
        if (!settle(caught)) toast.show({ tone: 'error', text: toMessage(caught) ?? '' });
        return 'error';
      }
    },
    [sendPassword, settle, toast, toMessage],
  );

  const confirmDelete = useCallback(async () => {
    if (dialog?.kind !== 'delete') return;
    const member = dialog.member;
    setError(null);
    try {
      const outcome = await run(() => staffApi.remove(member.id));
      if (!outcome.done) return;
      close();
      toast.show({ tone: 'success', text: t('toast.staffDeleted', { name: member.fullName }) });
      onDeleted(member);
      void refreshList();
    } catch (caught) {
      if (!settle(caught)) setError(toMessage(caught));
    }
  }, [dialog, run, close, toast, t, onDeleted, refreshList, settle, toMessage]);

  const confirmRole = useCallback(
    async (role: string) => {
      if (dialog?.kind !== 'role') return;
      const member = dialog.member;
      setError(null);
      try {
        const outcome = await run(() => staffApi.changeRole(member.id, role));
        if (!outcome.done) return;
        putStaff(queryClient, outcome.value.staff);
        close();
        void queryClient.invalidateQueries({ queryKey: STAFF_KEY });
        if (outcome.value.changed) {
          toast.show({
            tone: 'success',
            text: t('toast.staffRoleChanged', {
              name: member.fullName,
              role: t(`admin.staff.roles.${outcome.value.staff.role}`),
            }),
          });
        }
      } catch (caught) {
        if (settle(caught)) return;
        setError(toMessage(caught));
        // Список ролей мог измениться на сервере: перечитываем (дизайн §5.3).
        if (caught instanceof ApiError && caught.code === 'ROLE_NOT_ASSIGNABLE') {
          void queryClient.invalidateQueries({ queryKey: STAFF_KEY });
        }
      }
    },
    [dialog, run, queryClient, close, toast, t, settle, toMessage],
  );

  return {
    dialog,
    error,
    pending,
    open,
    close,
    confirmPassword,
    confirmDelete,
    confirmRole,
    resend,
  };
}

export type StaffActions = ReturnType<typeof useStaffActions>;
