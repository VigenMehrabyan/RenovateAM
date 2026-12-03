/**
 * Мелкие части раздела «Сотрудники» (дизайн 2026-12-admin-users §2.5, §4.2,
 * §4.4): пилюли статуса и «Это вы», карточка человека в диалогах, блок
 * «Письмо не отправлено».
 */
import { forwardRef, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui';
import type { StaffMember } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { staffStatus } from './use-staff';
import type { MailFailedVariant, StaffStatus } from './use-staff';

const STATUS_TONES: Record<StaffStatus, string> = {
  ACTIVE: 'border-success-100 bg-success-50 text-success-600',
  PENDING: 'border-amber-100 bg-amber-50 text-amber-700',
  EXPIRED: 'border-danger-100 bg-danger-50 text-danger-600',
  MAIL_FAILED: 'border-danger-100 bg-danger-50 text-danger-600',
};

/**
 * Статус пароля. Цветом статус не держится: у каждого свои слова. Перенос
 * по словам разрешён (армянское «Գաղտնաբառի ժամկետն անցել է» в узкой
 * колонке), по буквам нет.
 */
export function StaffStatusPill({ member }: { member: StaffMember }): JSX.Element {
  const { t } = useTranslation();
  const status = staffStatus(member);
  return (
    <span
      className={`inline-flex items-center whitespace-normal rounded-lg border px-2 py-0.5 text-left text-xs font-medium ${STATUS_TONES[status]}`}
      data-status={status}
    >
      {t(`admin.staff.status.${status}`)}
    </span>
  );
}

/** Строка под пилюлей: срок временного пароля или что сделать. */
export function StaffStatusHint({
  member,
  className = '',
}: {
  member: StaffMember;
  className?: string;
}): JSX.Element | null {
  const { t, i18n } = useTranslation();
  const status = staffStatus(member);
  if (status === 'ACTIVE') return null;
  return (
    <p className={`tnum text-xs text-ink-600 ${className}`}>
      {status === 'PENDING'
        ? t('admin.staff.status.pendingUntil', {
            date: formatDateTime(member.tempPasswordExpiresAt, i18n.language),
          })
        : t('admin.staff.status.expiredHint')}
    </p>
  );
}

export function YouPill(): JSX.Element {
  const { t } = useTranslation();
  return (
    <span className="pill border-accent-100 bg-accent-50 text-accent-500">
      {t('admin.staff.you')}
    </span>
  );
}

/** Кого касается диалог: имя и почта (дизайн §4.2). */
export function StaffPersonCard({ member }: { member: StaffMember }): JSX.Element {
  return (
    <div className="mt-3 rounded-md border border-ink-200 bg-ink-50 px-3 py-2">
      <p className="user-text text-sm font-medium text-ink-800">{member.fullName}</p>
      <p className="email-text text-sm text-ink-600">{member.email}</p>
    </div>
  );
}

/**
 * Почта не приняла письмо с паролем (решение заказчика 7а.2, дизайн §4.4).
 * Пароль сайт не хранит, поэтому «отправить заново» значит выпустить новый.
 * Блок постоянный, не тост: в нём действие, и его нужно прочитать.
 */
export const MailFailedAlert = forwardRef<
  HTMLDivElement,
  {
    member: StaffMember;
    variant: MailFailedVariant;
    /** Повторная отправка тоже не прошла. */
    again: boolean;
    pending: boolean;
    /** Ссылка «Изменить почту» на карточку: в списке есть, на карточке поле рядом. */
    showEditLink: boolean;
    /** Фокус на заголовок при появлении: блок появился в ответ на действие. */
    focusOnMount: boolean;
    onResend: () => void;
    onClose: () => void;
  }
>(function MailFailedAlert(
  { member, variant, again, pending, showEditLink, focusOnMount, onResend, onClose },
  ref,
) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLParagraphElement>(null);
  const email = '\u0000';
  const text = t(`admin.staff.mailFailed.${variant}`, { name: member.fullName, email });
  const [before, after] = text.split(email);

  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
  }, [focusOnMount]);

  return (
    <div
      ref={ref}
      className="mt-4 rounded-xl border border-ink-200 border-l-[3px] border-l-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-700"
      role="status"
      data-testid="mail-failed"
    >
      <p ref={headingRef} tabIndex={-1} className="font-semibold">
        {t('admin.staff.mailFailed.title')}
      </p>
      <p className="user-text mt-1">
        {before}
        {after !== undefined ? <span className="email-text">{member.email}</span> : null}
        {after}
      </p>
      {again ? (
        <p className="mt-2">
          {t('admin.staff.mailFailed.again')}
          {showEditLink ? (
            <>
              {' '}
              <Link
                to={`/admin/staff/${member.id}`}
                className="touch-target inline-flex items-center underline underline-offset-4"
              >
                {t('admin.staff.mailFailed.editEmail')}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:inline-grid">
        <Button type="button" variant="secondary" className="sm:min-w-[9rem]" onClick={onClose}>
          {t('common.close')}
        </Button>
        <Button
          type="button"
          className="sm:min-w-[9rem]"
          disabled={pending}
          aria-busy={pending ? 'true' : undefined}
          onClick={onResend}
        >
          {pending ? t('admin.staff.confirm.sending') : t('admin.staff.mailFailed.resend')}
        </Button>
      </div>
    </div>
  );
});
