/**
 * Диалоги раздела «Сотрудники» (дизайн 2026-12-admin-users §4.2, §5.2, §5.3)
 * на общем `ConfirmDialog`: тот же нативный `<dialog>`, Escape, возврат
 * фокуса и замок от двойного нажатия у самого запроса (`useStaffActions`).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Select } from '@/components/ui';
import { ConfirmDialog } from '@/features/admin-bulk/ConfirmDialog';
import type { AssignableStaffRole } from '@/lib/api-types';
import { StaffPersonCard } from './StaffParts';
import type { StaffActions } from './use-staff';

export function StaffDialogs({
  actions,
  assignableRoles,
  ttlHours,
}: {
  actions: StaffActions;
  assignableRoles: readonly AssignableStaffRole[];
  ttlHours: number;
}): JSX.Element | null {
  const { dialog } = actions;
  if (!dialog) return null;
  if (dialog.kind === 'password') return <PasswordDialog actions={actions} ttlHours={ttlHours} />;
  if (dialog.kind === 'delete') return <DeleteDialog actions={actions} />;
  return <RoleDialog actions={actions} assignableRoles={assignableRoles} />;
}

/**
 * Новый пароль. Действие обратимое (подтверждение `primary`), но фокус на
 * «Отмена»: у него последствия для чужих сессий (К-В.1).
 */
function PasswordDialog({
  actions,
  ttlHours,
}: {
  actions: StaffActions;
  ttlHours: number;
}): JSX.Element | null {
  const { t } = useTranslation();
  const member = actions.dialog?.member;
  if (!member) return null;
  return (
    <ConfirmDialog
      title={t('admin.staff.confirm.passwordTitle')}
      warning={<Alert tone="warning">{t('admin.staff.confirm.passwordWarning')}</Alert>}
      confirmLabel={t('admin.staff.confirm.send')}
      pendingLabel={t('admin.staff.confirm.sending')}
      tone="neutral"
      initialFocus="cancel"
      requireCount={null}
      pending={actions.pending}
      error={actions.error}
      onConfirm={() => void actions.confirmPassword()}
      onCancel={actions.close}
    >
      <StaffPersonCard member={member} />
      <p className="user-text mt-3 text-sm text-ink-700">
        {t('admin.staff.confirm.passwordBody', { email: member.email, hours: ttlHours })}
      </p>
    </ConfirmDialog>
  );
}

/** Удаление (К-Е.1): фокус на «Отмена», Escape закрывает, ввода числа нет. */
function DeleteDialog({ actions }: { actions: StaffActions }): JSX.Element | null {
  const { t } = useTranslation();
  const member = actions.dialog?.member;
  if (!member) return null;
  return (
    <ConfirmDialog
      title={t('admin.staff.confirm.deleteTitle')}
      warning={<Alert tone="danger">{t('admin.staff.confirm.deleteWarning')}</Alert>}
      confirmLabel={t('admin.staff.confirm.delete')}
      pendingLabel={t('admin.confirm.deleting')}
      tone="danger"
      requireCount={null}
      pending={actions.pending}
      error={actions.error}
      onConfirm={() => void actions.confirmDelete()}
      onCancel={actions.close}
    >
      <StaffPersonCard member={member} />
      <p className="mt-4 text-sm font-semibold text-ink-800">
        {t('admin.staff.confirm.keepsTitle')}
      </p>
      <ul className="mt-1 list-disc pl-5 text-sm text-ink-700">
        <li>{t('admin.staff.confirm.keepsName')}</li>
        <li>{t('admin.staff.confirm.keepsWork')}</li>
      </ul>
      <p className="mt-3 text-sm text-ink-700">{t('admin.staff.confirm.freed')}</p>
      <p className="mt-1 text-sm text-ink-700">{t('admin.staff.confirm.noRestore')}</p>
    </ConfirmDialog>
  );
}

/**
 * Смена роли (К-Д.1, К-Д.2). Варианты из `assignableRoles` сервера, кроме
 * текущей: один предвыбран, несколько ждут выбора.
 */
function RoleDialog({
  actions,
  assignableRoles,
}: {
  actions: StaffActions;
  assignableRoles: readonly AssignableStaffRole[];
}): JSX.Element | null {
  const { t } = useTranslation();
  const member = actions.dialog?.member;
  const options = assignableRoles.filter((role) => role !== member?.role);
  const [role, setRole] = useState<string>(options.length === 1 ? (options[0] ?? '') : '');
  if (!member) return null;
  return (
    <ConfirmDialog
      title={t('admin.staff.confirm.roleTitle')}
      warning={<Alert tone="warning">{t('admin.staff.confirm.roleWarning')}</Alert>}
      confirmLabel={t('admin.staff.confirm.roleConfirm')}
      pendingLabel={t('admin.staff.confirm.changing')}
      tone="neutral"
      initialFocus="field"
      confirmDisabled={role === ''}
      requireCount={null}
      pending={actions.pending}
      error={actions.error}
      onConfirm={() => void actions.confirmRole(role)}
      onCancel={actions.close}
    >
      <StaffPersonCard member={member} />
      <p className="mt-3 text-sm text-ink-700">
        {t('admin.staff.confirm.roleCurrent', { role: t(`admin.staff.roles.${member.role}`) })}
      </p>
      <div className="mt-3">
        <label className="field-label" htmlFor="staff-new-role">
          {t('admin.staff.confirm.roleField')}
        </label>
        <Select
          id="staff-new-role"
          value={role}
          disabled={actions.pending}
          onChange={(event) => setRole(event.target.value)}
        >
          {options.length > 1 ? (
            <option value="" disabled>
              {t('admin.staff.fields.rolePlaceholder')}
            </option>
          ) : null}
          {options.map((option) => (
            <option key={option} value={option}>
              {t(`admin.staff.roles.${option}`)}
            </option>
          ))}
        </Select>
      </div>
    </ConfirmDialog>
  );
}
