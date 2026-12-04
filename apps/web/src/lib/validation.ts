/**
 * Схемы форм. Сообщения — это **ключи i18n**, а не готовый текст: строки в
 * компонентах не хардкодятся, перевод подставляется на отрисовке ошибки.
 */
import { MAX_AREA_SQM, MIN_AREA_SQM } from '@renovateam/pricing-core';
import { z } from 'zod';

/** Армянский номер: +374 и восемь цифр (MVP US-2). */
export const ARMENIAN_PHONE_PATTERN = /^\+374\d{8}$/;

/**
 * Пароль: не короче 8 символов, минимум одна **латинская** буква и одна цифра.
 * Ровно правило сервера (`PASSWORD_RULE` в `register.dto.ts`): раньше сайт
 * считал буквой и кириллицу, и армянские буквы, пропускал «Пароль123», а
 * сервер отвечал ошибкой. Решение заказчика (план 2026-12-admin-users, §7,
 * ответ 3): везде, где проверяется пароль, буква значит A-Z или a-z.
 */
export const PASSWORD_LETTER = /[A-Za-z]/;
export const PASSWORD_DIGIT = /\d/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * Приводит армянский номер к `+374XXXXXXXX` или возвращает `null`.
 *
 * Принимаются `099...`, `+374 99 ...`, `00374...`, пробелы, дефисы и скобки:
 * так номер пишут люди. Общая для чата и формы сотрудника (контракт чата
 * §5.1 «Контакты», план 2026-12-admin-users К-А.8): на сервер уходит уже
 * приведённая строка.
 */
export function normalizeArmenianPhone(raw: string): string | null {
  // Разделители: всё, что человек ставит ради читаемости.
  const compact = raw.replace(/[\s()\u2010-\u2015-]/g, '');
  if (!/^\+?\d+$/.test(compact)) return null;

  const digits = compact.replace(/^\+/, '');
  let national: string;
  if (digits.startsWith('00374')) national = digits.slice(5);
  else if (digits.startsWith('374')) national = digits.slice(3);
  // Местная запись: ведущий ноль заменяется кодом страны.
  else if (digits.startsWith('0')) national = digits.slice(1);
  else national = digits;

  const normalized = `+374${national}`;
  return ARMENIAN_PHONE_PATTERN.test(normalized) ? normalized : null;
}

export const calculatorSchema = z.object({
  areaSqm: z
    .number({
      required_error: 'calculator.validation.areaRequired',
      invalid_type_error: 'calculator.validation.areaNumber',
    })
    .refine((value) => Number.isFinite(value), 'calculator.validation.areaNumber')
    .refine(
      (value) => value >= MIN_AREA_SQM && value <= MAX_AREA_SQM,
      'calculator.validation.areaRange',
    ),
  objectType: z.enum(['APARTMENT', 'HOUSE'], {
    required_error: 'calculator.validation.optionRequired',
  }),
  workScope: z.enum(['TURNKEY', 'FINISHING', 'ROUGH'], {
    required_error: 'calculator.validation.optionRequired',
  }),
  finishPackage: z.enum(['STANDARD', 'DESIGNER'], {
    required_error: 'calculator.validation.optionRequired',
  }),
  condition: z.enum(['NEW_BUILDING', 'SECONDARY_WITH_DEMOLITION'], {
    required_error: 'calculator.validation.optionRequired',
  }),
  ceilingHeight: z.enum(['UP_TO_3M', 'FROM_3M'], {
    required_error: 'calculator.validation.optionRequired',
  }),
});

export type CalculatorValues = z.infer<typeof calculatorSchema>;

export const registerSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, 'auth.validation.fullNameRequired')
    .min(2, 'auth.validation.fullNameShort')
    .max(200, 'auth.validation.fullNameShort'),
  email: z
    .string()
    .trim()
    .min(1, 'auth.validation.emailRequired')
    .email('auth.validation.emailInvalid'),
  phone: z
    .string()
    .trim()
    .min(1, 'auth.validation.phoneRequired')
    .regex(ARMENIAN_PHONE_PATTERN, 'auth.validation.phoneInvalid'),
  address: z
    .string()
    .trim()
    .min(1, 'auth.validation.addressRequired')
    .min(5, 'auth.validation.addressShort')
    .max(500, 'auth.validation.addressShort'),
  password: z
    .string()
    .min(1, 'auth.validation.passwordRequired')
    .min(PASSWORD_MIN_LENGTH, 'auth.validation.passwordShort')
    .regex(PASSWORD_LETTER, 'auth.validation.passwordWeak')
    .regex(PASSWORD_DIGIT, 'auth.validation.passwordWeak'),
});

export type RegisterValues = z.infer<typeof registerSchema>;

/**
 * Адрес объекта в заявке. Границы те же, что у контактного адреса при
 * регистрации: сервер проверяет ровно это (CreateRequestDto).
 */
export const requestAddressSchema = z
  .string()
  .trim()
  .min(1, 'auth.validation.addressRequired')
  .min(5, 'auth.validation.addressShort')
  .max(500, 'auth.validation.addressShort');

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'auth.validation.emailRequired')
    .email('auth.validation.emailInvalid'),
  password: z.string().min(1, 'auth.validation.passwordRequired'),
});

export type LoginValues = z.infer<typeof loginSchema>;

/** Запрос письма со ссылкой восстановления: один адрес, те же правила. */
export const forgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, 'auth.validation.emailRequired')
    .email('auth.validation.emailInvalid'),
});

export type ForgotPasswordValues = z.infer<typeof forgotPasswordSchema>;

/**
 * Новый пароль по ссылке из письма. Правила — те же, что при регистрации
 * (то же выражение, та же пара ключей ошибок): восстановление не должно
 * становиться способом завести пароль слабее разрешённого. Повтор проверяется
 * здесь, а не на сервере: опечатку видно сразу, без запроса и без расхода
 * одноразовой ссылки.
 */
export const resetPasswordSchema = z
  .object({
    password: z
      .string()
      .min(1, 'auth.validation.passwordRequired')
      .min(PASSWORD_MIN_LENGTH, 'auth.validation.passwordShort')
      .regex(PASSWORD_LETTER, 'auth.validation.passwordWeak')
      .regex(PASSWORD_DIGIT, 'auth.validation.passwordWeak'),
    passwordConfirm: z.string().min(1, 'auth.validation.passwordConfirmRequired'),
  })
  .refine((values) => values.password === values.passwordConfirm, {
    message: 'auth.validation.passwordMismatch',
    path: ['passwordConfirm'],
  });

export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;

/**
 * Обязательная смена временного пароля (план 2026-12-admin-users, Р-4, К-Б.12).
 * Текущий (временный) пароль обязателен: смену с чужой незакрытой вкладки
 * сделать нельзя. Совпадение нового с текущим ловится до запроса, сервер
 * отвечает на то же `PASSWORD_SAME_AS_CURRENT`.
 */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'auth.validation.passwordRequired')
      .max(PASSWORD_MAX_LENGTH, 'auth.validation.passwordLong'),
    newPassword: z
      .string()
      .min(1, 'auth.validation.passwordRequired')
      .min(PASSWORD_MIN_LENGTH, 'auth.validation.passwordShort')
      .max(PASSWORD_MAX_LENGTH, 'auth.validation.passwordLong')
      .regex(PASSWORD_LETTER, 'auth.validation.passwordWeak')
      .regex(PASSWORD_DIGIT, 'auth.validation.passwordWeak'),
    newPasswordConfirm: z.string().min(1, 'auth.validation.passwordConfirmRequired'),
  })
  .superRefine((values, ctx) => {
    if (values.newPassword !== '' && values.newPassword === values.currentPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newPassword'],
        message: 'auth.validation.passwordSameAsCurrent',
      });
    }
    if (values.newPasswordConfirm !== '' && values.newPasswordConfirm !== values.newPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['newPasswordConfirm'],
        message: 'auth.validation.passwordMismatch',
      });
    }
  });

export type ChangePasswordValues = z.infer<typeof changePasswordSchema>;

/**
 * Имя сотрудника (контракт §3.3): буквы латиницы, кириллицы, армянского,
 * пробел, дефис, апостроф и точка; первая буква обязательна.
 *
 * Выражение то же, что у сервера (`STAFF_NAME` в
 * `apps/api/src/modules/auth/staff/staff-fields.ts`): буква любого из трёх
 * письмен, в том числе с диакритикой («José García»). Сверка с живым
 * сервером 4 декабря показала, что прежнее `[A-Za-z...]` такие имена
 * отвергало, а сервер принимал.
 */
export const STAFF_NAME_PATTERN =
  /^(?:(?=\p{L})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Armenian}])(?:(?=\p{L})[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Armenian}]|[ .'-])*$/u;

/**
 * Форма сотрудника: создание и правка (К-А.6-К-А.9). Все поля проверяются
 * сразу, одним проходом (К-А.10). Телефон принимается в любой привычной
 * записи и уходит на сервер приведённым (`normalizeArmenianPhone`).
 *
 * Имена полей нарочно не `email` и `phone`: по стандартным именам браузер
 * подставляет данные самого владельца вопреки `autocomplete="off"`, а
 * владелец вводит чужие (дизайн §3.2). В тело запроса они переводятся в
 * имена контракта.
 */
export const staffSchema = z.object({
  staffFullName: z
    .string()
    .trim()
    .min(1, 'auth.validation.fullNameRequired')
    .min(2, 'auth.validation.fullNameShort')
    .max(200, 'auth.validation.fullNameLong')
    .regex(STAFF_NAME_PATTERN, 'admin.staff.validation.fullNameChars'),
  staffEmail: z
    .string()
    .trim()
    .min(1, 'auth.validation.emailRequired')
    .max(320, 'auth.validation.emailInvalid')
    .email('auth.validation.emailInvalid'),
  staffPhone: z
    .string()
    .trim()
    .min(1, 'auth.validation.phoneRequired')
    .refine((value) => normalizeArmenianPhone(value) !== null, 'auth.validation.phoneInvalid'),
  staffRole: z.string().min(1, 'admin.staff.fields.roleRequired'),
});

export type StaffValues = z.infer<typeof staffSchema>;

export const decisionSchema = z
  .object({
    reason: z
      .enum(['TOO_EXPENSIVE', 'TOO_LONG', 'CHOSE_ANOTHER', 'POSTPONED', 'OTHER'], {
        required_error: 'cabinet.decision.reasonRequired',
        invalid_type_error: 'cabinet.decision.reasonRequired',
      })
      .optional(),
    comment: z.string().trim().optional(),
  })
  .superRefine((values, ctx) => {
    if (!values.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'cabinet.decision.reasonRequired',
      });
      return;
    }
    if (values.reason === 'OTHER' && !values.comment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['comment'],
        message: 'cabinet.decision.commentRequired',
      });
    }
  });

export type DecisionValues = z.infer<typeof decisionSchema>;

export const quoteUploadSchema = z.object({
  totalAmount: z
    .number({ invalid_type_error: 'admin.request.quoteTotalRequired' })
    .refine((value) => Number.isFinite(value) && value > 0, 'admin.request.quoteTotalRequired'),
});

export const statusChangeSchema = z
  .object({
    to: z.enum(['NEW', 'IN_PROGRESS', 'NEEDS_INFO', 'QUOTE_READY', 'ACCEPTED', 'REJECTED']),
    comment: z.string().trim().optional(),
  })
  .superRefine((values, ctx) => {
    if (values.to === 'NEEDS_INFO' && !values.comment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['comment'],
        message: 'admin.request.statusCommentRequired',
      });
    }
  });

const positiveRate = z
  .number({ invalid_type_error: 'admin.rates.positiveRequired' })
  .refine((value) => Number.isFinite(value) && value > 0, 'admin.rates.positiveRequired');

export const ratesSchema = z
  .object({
    base_rate_amd: positiveRate,
    scope_turnkey: positiveRate,
    scope_finishing: positiveRate,
    scope_rough: positiveRate,
    object_apartment: positiveRate,
    object_house: positiveRate,
    condition_new: positiveRate,
    condition_secondary: positiveRate,
    ceiling_up_to_3m: positiveRate,
    ceiling_from_3m: positiveRate,
    range_min: positiveRate,
    range_max: positiveRate,
    note: z.string().trim().max(500).optional(),
  })
  .refine((values) => values.range_min <= values.range_max, {
    message: 'admin.rates.rangeOrderRequired',
    path: ['range_min'],
  });

export type RatesValues = z.infer<typeof ratesSchema>;
