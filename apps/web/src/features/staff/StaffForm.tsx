/**
 * Форма сотрудника: создание и правка (дизайн 2026-12-admin-users §3).
 *
 *  - Все ошибки сразу, у своих полей, фокус на первом; введённое не
 *    теряется (К-А.10). Ответ `422` раскладывается по `details`, `409` по
 *    коду на своё поле, общие ошибки в плашке над формой (текст по коду).
 *  - Телефон принимается в любой привычной записи и уходит приведённым
 *    (`normalizeArmenianPhone`, К-А.8); на `blur` поле показывает, что
 *    сохранится.
 *  - Имена полей нестандартные и `autoComplete="off"`: владелец вводит чужие
 *    данные, браузер не должен подставлять его собственные.
 *  - Правка отправляет только изменённые поля; «Сохранить» недоступна, пока
 *    изменений нет и пока идёт запрос (К-Г.2). Роль формой не меняется: это
 *    отдельный вызов (К-Г.1, К-Д.1).
 */
import { useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Alert, Button, ButtonLink, Field, Select, TextInput, describedBy } from '@/components/ui';
import type {
  AssignableStaffRole,
  CreateStaffBody,
  StaffMember,
  UpdateStaffBody,
} from '@/lib/api-types';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';
import { normalizeArmenianPhone, staffSchema } from '@/lib/validation';
import type { StaffValues } from '@/lib/validation';
import { useLockedRunner } from './use-staff';

type FormField = keyof StaffValues;

/** Поле API (как в `details` ответа сервера) и поле формы. */
const FIELD_OF_API: Record<string, FormField> = {
  fullName: 'staffFullName',
  email: 'staffEmail',
  phone: 'staffPhone',
  role: 'staffRole',
};

/** Порядок полей на экране: фокус уходит на первое с ошибкой. */
const FIELD_ORDER: readonly FormField[] = [
  'staffFullName',
  'staffEmail',
  'staffPhone',
  'staffRole',
];

/** Текст под полем, когда сервер отверг значение (`422` с `details`). */
const INVALID_MESSAGE: Record<FormField, string> = {
  staffFullName: 'admin.staff.validation.fullNameChars',
  staffEmail: 'auth.validation.emailInvalid',
  staffPhone: 'auth.validation.phoneInvalid',
  staffRole: 'admin.staff.fields.roleRequired',
};

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function phoneOf(raw: string): string {
  return normalizeArmenianPhone(raw) ?? raw.trim();
}

export type StaffFormProps =
  | {
      mode: 'create';
      assignableRoles: readonly AssignableStaffRole[];
      ttlHours: number;
      onCreate: (body: CreateStaffBody) => Promise<void>;
    }
  | {
      mode: 'edit';
      member: StaffMember;
      /** Есть ли куда менять роль: кнопка «Сменить роль» рядом со значением. */
      canChangeRole: boolean;
      onChangeRole: () => void;
      onUpdate: (body: UpdateStaffBody) => Promise<StaffMember | null>;
    };

export function StaffForm(props: StaffFormProps): JSX.Element {
  const { t } = useTranslation();
  const toMessage = useErrorMessage();
  const { pending, run } = useLockedRunner();
  const [formError, setFormError] = useState<string | null>(null);
  const [maybeCreated, setMaybeCreated] = useState(false);
  /** Прошлая попытка создания упала по сети: ответ мог потеряться (К-А.12). */
  const lostResponse = useRef(false);

  const member = props.mode === 'edit' ? props.member : null;
  const roles = props.mode === 'create' ? props.assignableRoles : [];
  const emailEditable = member ? member.can.editEmail : true;

  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    reset,
    formState: { errors },
  } = useForm<StaffValues>({
    resolver: zodResolver(staffSchema),
    defaultValues: member
      ? {
          staffFullName: member.fullName,
          staffEmail: member.email,
          staffPhone: member.phone,
          staffRole: member.role,
        }
      : {
          staffFullName: '',
          staffEmail: '',
          staffPhone: '',
          staffRole: roles.length === 1 ? (roles[0] ?? '') : '',
        },
  });

  const values = watch();
  const changes: UpdateStaffBody = {};
  if (member) {
    if (values.staffFullName.trim() !== member.fullName)
      changes.fullName = values.staffFullName.trim();
    if (emailEditable && !sameEmail(values.staffEmail, member.email)) {
      changes.email = values.staffEmail.trim();
    }
    if (phoneOf(values.staffPhone) !== member.phone) changes.phone = phoneOf(values.staffPhone);
  }
  const dirty = Object.keys(changes).length > 0;
  const emailChanged =
    member !== null && emailEditable && !sameEmail(values.staffEmail, member.email);

  /** Ошибка сервера: на поле, если она про поле; иначе в плашку над формой. */
  const applyServerError = (caught: unknown): void => {
    const marks: Partial<Record<FormField, string>> = {};
    if (caught instanceof ApiError) {
      if (caught.code === 'VALIDATION_FAILED') {
        for (const detail of caught.details) {
          const field = FIELD_OF_API[detail.field];
          if (field) marks[field] = INVALID_MESSAGE[field];
        }
      } else if (caught.code === 'EMAIL_ALREADY_REGISTERED') {
        marks.staffEmail = 'admin.staff.errors.emailTaken';
        if (caught.details.some((detail) => detail.field === 'phone')) {
          marks.staffPhone = 'errors.PHONE_ALREADY_USED';
        }
      } else if (caught.code === 'PHONE_ALREADY_USED') {
        marks.staffPhone = 'errors.PHONE_ALREADY_USED';
      }
    }
    // Поле роли видно только при нескольких вариантах. Иначе ошибка роли
    // (живой сервер: `422 VALIDATION_FAILED`, `field: 'role'`) идёт в плашку,
    // а не на поле, которого нет на экране.
    if (marks.staffRole && !(props.mode === 'create' && roles.length > 1)) {
      delete marks.staffRole;
      if (FIELD_ORDER.every((field) => !marks[field])) {
        setFormError(toMessage(caught));
        return;
      }
    }
    const marked = FIELD_ORDER.filter((field) => marks[field]);
    if (marked.length === 0) {
      setFormError(toMessage(caught));
      return;
    }
    marked.forEach((field, index) => {
      setError(field, { type: 'server', message: marks[field] }, { shouldFocus: index === 0 });
    });
  };

  const onSubmit = handleSubmit(async (form) => {
    if (props.mode === 'edit' && !dirty) return;
    setFormError(null);
    await run(async () => {
      try {
        if (props.mode === 'create') {
          await props.onCreate({
            fullName: form.staffFullName,
            email: form.staffEmail,
            phone: phoneOf(form.staffPhone),
            role: form.staffRole,
          });
          return;
        }
        const saved = await props.onUpdate(changes);
        if (saved) {
          reset({
            staffFullName: saved.fullName,
            staffEmail: saved.email,
            staffPhone: saved.phone,
            staffRole: saved.role,
          });
        }
      } catch (caught) {
        const network = caught instanceof ApiError && caught.code === 'NETWORK';
        if (
          props.mode === 'create' &&
          lostResponse.current &&
          caught instanceof ApiError &&
          caught.code === 'EMAIL_ALREADY_REGISTERED'
        ) {
          setMaybeCreated(true);
        }
        lostResponse.current = network;
        applyServerError(caught);
      }
    });
  });

  const fieldError = (name: FormField): string | undefined => {
    const message = errors[name]?.message;
    return message ? t(message) : undefined;
  };

  const emailHint =
    props.mode === 'create'
      ? t('admin.staff.fields.emailHintCreate')
      : t('admin.staff.fields.emailHintEdit');

  return (
    <form onSubmit={onSubmit} noValidate className="max-w-xl">
      {formError ? (
        <Alert tone="danger" className="mb-4" title={t('errors.title')}>
          {formError}
        </Alert>
      ) : null}

      <div className="grid gap-4">
        <Field
          id="staffFullName"
          label={t('admin.staff.fields.fullName')}
          error={fieldError('staffFullName')}
        >
          <TextInput
            id="staffFullName"
            type="text"
            autoComplete="off"
            autoCapitalize="words"
            aria-invalid={Boolean(fieldError('staffFullName'))}
            aria-describedby={describedBy('staffFullName', undefined, fieldError('staffFullName'))}
            {...register('staffFullName')}
          />
        </Field>

        {emailEditable ? (
          <div>
            <Field
              id="staffEmail"
              label={t('admin.staff.fields.email')}
              hint={emailHint}
              error={fieldError('staffEmail')}
            >
              <TextInput
                id="staffEmail"
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(fieldError('staffEmail'))}
                aria-describedby={describedBy('staffEmail', emailHint, fieldError('staffEmail'))}
                {...register('staffEmail')}
              />
            </Field>
            {maybeCreated ? (
              <Alert tone="info" className="mt-2">
                {t('admin.staff.maybeCreated')}{' '}
                <Link
                  to="/admin/staff"
                  className="touch-target inline-flex items-center underline underline-offset-4"
                >
                  {t('admin.staff.back')}
                </Link>
              </Alert>
            ) : null}
            {emailChanged ? (
              <Alert tone="warning" className="mt-2">
                {t('admin.staff.emailChangeNote')}
              </Alert>
            ) : null}
          </div>
        ) : (
          <StaticValue
            label={t('admin.staff.fields.email')}
            value={member?.email ?? ''}
            hint={t('admin.staff.fields.emailOwnLocked')}
            email
          />
        )}

        <Field
          id="staffPhone"
          label={t('admin.staff.fields.phone')}
          hint={t('admin.staff.fields.phoneHint')}
          error={fieldError('staffPhone')}
        >
          <TextInput
            id="staffPhone"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            aria-invalid={Boolean(fieldError('staffPhone'))}
            aria-describedby={describedBy(
              'staffPhone',
              t('admin.staff.fields.phoneHint'),
              fieldError('staffPhone'),
            )}
            {...register('staffPhone', {
              // На blur поле показывает приведённый номер: что сохранится.
              onBlur: (event: { target: { value: string } }) => {
                const normalized = normalizeArmenianPhone(event.target.value);
                if (normalized && normalized !== event.target.value) {
                  setValue('staffPhone', normalized, { shouldDirty: true });
                }
              },
            })}
          />
        </Field>

        {props.mode === 'create' ? (
          roles.length > 1 ? (
            <Field
              id="staffRole"
              label={t('admin.staff.fields.role')}
              error={fieldError('staffRole')}
            >
              <Select
                id="staffRole"
                aria-invalid={Boolean(fieldError('staffRole'))}
                aria-describedby={describedBy('staffRole', undefined, fieldError('staffRole'))}
                {...register('staffRole')}
              >
                <option value="" disabled>
                  {t('admin.staff.fields.rolePlaceholder')}
                </option>
                {roles.map((role) => (
                  <option key={role} value={role}>
                    {t(`admin.staff.roles.${role}`)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <StaticValue
              label={t('admin.staff.fields.role')}
              value={roles[0] ? t(`admin.staff.roles.${roles[0]}`) : ''}
              hint={t('admin.staff.fields.roleOnly')}
            />
          )
        ) : (
          <StaticValue
            label={t('admin.staff.fields.role')}
            value={member ? t(`admin.staff.roles.${member.role}`) : ''}
            action={
              props.canChangeRole ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={props.onChangeRole}
                >
                  {t('admin.staff.changeRole')}
                </Button>
              ) : null
            }
          />
        )}
      </div>

      {props.mode === 'create' ? (
        <p className="mt-4 text-sm text-ink-600">
          {t('admin.staff.createNote', { hours: props.ttlHours })}
        </p>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:inline-grid">
        <ButtonLink to="/admin/staff" variant="secondary" className="sm:min-w-[9rem]">
          {t('common.cancel')}
        </ButtonLink>
        <Button
          type="submit"
          className="sm:min-w-[9rem]"
          disabled={pending || (props.mode === 'edit' && !dirty)}
          aria-busy={pending ? 'true' : undefined}
        >
          {props.mode === 'create'
            ? pending
              ? t('admin.staff.creating')
              : t('admin.staff.create')
            : pending
              ? t('common.saving')
              : t('common.save')}
        </Button>
      </div>
    </form>
  );
}

/**
 * Значение без поля ввода: роль при одном варианте, своя почта владельца.
 * Отключённое поле хуже: тусклый текст, а программа чтения называет его
 * «недоступным» без объяснения (дизайн §3.3).
 */
function StaticValue({
  label,
  value,
  hint,
  action,
  email = false,
}: {
  label: string;
  value: string;
  hint?: string;
  action?: JSX.Element | null;
  email?: boolean;
}): JSX.Element {
  return (
    <div>
      <p className="field-label">{label}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={`py-1 text-base text-ink-800 ${email ? 'email-text' : ''}`}>{value}</p>
        {action}
      </div>
      {hint ? <p className="mt-1 text-sm text-ink-500">{hint}</p> : null}
    </div>
  );
}
