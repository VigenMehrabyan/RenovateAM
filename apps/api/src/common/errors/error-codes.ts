/**
 * Машинные коды ошибок API (docs/ARCHITECTURE.md §9).
 * Коды стабильны: фронт по ним выбирает локализованный текст (ru/hy/en).
 */
export const ErrorCode = {
  // 400
  TOKEN_INVALID: 'TOKEN_INVALID',
  MALFORMED_REQUEST: 'MALFORMED_REQUEST',
  // 401
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCESS_TOKEN_EXPIRED: 'ACCESS_TOKEN_EXPIRED',
  REFRESH_INVALID: 'REFRESH_INVALID',
  // 403
  FORBIDDEN: 'FORBIDDEN',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  /**
   * Разговор в чате продолжается только с контактами: приветствие и первый
   * вопрос бесплатны (docs/CHAT.md §5.1). Отдельный код от FORBIDDEN:
   * виджету надо не «нельзя», а «покажи форму контактов».
   */
  CHAT_CONTACTS_REQUIRED: 'CHAT_CONTACTS_REQUIRED',
  /**
   * Пароль временный: до смены сервер отвечает только на GET /auth/me и
   * POST /auth/change-password (docs/requirements/2026-12-admin-users-plan.md, Р-4).
   */
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  /** Временный пароль верен, но срок вышел: вход и смена пароля отказывают. */
  TEMP_PASSWORD_EXPIRED: 'TEMP_PASSWORD_EXPIRED',
  /** Удалить себя, сменить свою роль, свой пароль через раздел, свою почту. */
  SELF_ACTION_FORBIDDEN: 'SELF_ACTION_FORBIDDEN',
  /** Любое действие раздела «Сотрудники» над чужим SUPER_ADMIN. */
  SUPER_ADMIN_PROTECTED: 'SUPER_ADMIN_PROTECTED',
  // 404
  NOT_FOUND: 'NOT_FOUND',
  /**
   * Разговора нет или он старше суток. Один код на оба случая намеренно:
   * виджет в обоих молча начинает новую сессию, и различать ему нечего.
   */
  CHAT_SESSION_NOT_FOUND: 'CHAT_SESSION_NOT_FOUND',
  // 409
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  DECISION_ALREADY_MADE: 'DECISION_ALREADY_MADE',
  INVALID_STATUS_TRANSITION: 'INVALID_STATUS_TRANSITION',
  /**
   * Переход в QUOTE_READY сам по себе разрешён, но смета ещё не загружена.
   * Отдельный код от INVALID_STATUS_TRANSITION: это не запрет, а невыполненное
   * условие — сметчику надо сказать, что сделать, а не что нельзя.
   */
  QUOTE_REQUIRED: 'QUOTE_REQUIRED',
  TOKEN_ALREADY_USED: 'TOKEN_ALREADY_USED',
  FILE_LIMIT_REACHED: 'FILE_LIMIT_REACHED',
  UPLOAD_NOT_FOUND: 'UPLOAD_NOT_FOUND',
  ALREADY_VERIFIED: 'ALREADY_VERIFIED',
  /** Заявка отклонена: лента обсуждения остаётся, но только для чтения. */
  DISCUSSION_CLOSED: 'DISCUSSION_CLOSED',
  /**
   * Массовая операция «все по фильтру»: число записей на сервере уже не то,
   * что видел администратор (кто-то создал или удалил запись). Ничего не
   * изменено; новое число в details[0].value, диалог просит подтвердить снова.
   */
  SELECTION_CHANGED: 'SELECTION_CHANGED',
  /** Телефон у другого действующего сотрудника (почта свободна). */
  PHONE_ALREADY_USED: 'PHONE_ALREADY_USED',
  // 410
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  ESTIMATE_EXPIRED: 'ESTIMATE_EXPIRED',
  // 413 / 415
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  // 422
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  AREA_OUT_OF_RANGE: 'AREA_OUT_OF_RANGE',
  COMMENT_REQUIRED: 'COMMENT_REQUIRED',
  /**
   * Массовая операция «все по фильтру»: записей больше предела (500).
   * Ничего не изменено; число и предел в details, сайт просит сузить фильтры.
   */
  SELECTION_TOO_LARGE: 'SELECTION_TOO_LARGE',
  /** Роль не из ASSIGNABLE_STAFF_ROLES: создание и смена роли сотрудника. */
  ROLE_NOT_ASSIGNABLE: 'ROLE_NOT_ASSIGNABLE',
  /** POST /auth/change-password: текущий пароль не совпал. */
  CURRENT_PASSWORD_WRONG: 'CURRENT_PASSWORD_WRONG',
  /** POST /auth/change-password: новый пароль равен текущему. */
  PASSWORD_SAME_AS_CURRENT: 'PASSWORD_SAME_AS_CURRENT',
  // 429
  RATE_LIMITED: 'RATE_LIMITED',
  RESEND_TOO_SOON: 'RESEND_TOO_SOON',
  /** Антидубль заявок: больше трёх штук в час от одного клиента. */
  REQUEST_LIMIT_REACHED: 'REQUEST_LIMIT_REACHED',
  /**
   * Предел сообщений посетителя на один разговор в чате (60, §5.1).
   * Отдельный код от RATE_LIMITED: это не «слишком часто», а «хватит
   * на эту сессию» — виджету стоит предложить живого человека.
   */
  CHAT_SESSION_EXHAUSTED: 'CHAT_SESSION_EXHAUSTED',
  // 500
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  // 502
  /** Почтовый канал отказался принять письмо: отправка не удалась. */
  EMAIL_DELIVERY_FAILED: 'EMAIL_DELIVERY_FAILED',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Элемент `details`. `value` несут только ошибки, где сайту нужно число
 * (SELECTION_CHANGED, SELECTION_TOO_LARGE); прежние details его не содержат.
 */
export interface ApiErrorDetail {
  field: string;
  code: string;
  value?: number;
}

/** Тело ответа об ошибке — единое для всех 4xx/5xx. */
export interface ApiErrorBody {
  error: {
    code: ErrorCodeValue | string;
    message: string;
    details?: ApiErrorDetail[];
    requestId: string;
  };
}
