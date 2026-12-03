import type { DecisionResult, Locale, UserRole } from '@db/enums';

/** DI-токен публичного сервиса уведомлений. */
export const NOTIFICATIONS_PUBLIC_SERVICE = 'NOTIFICATIONS_PUBLIC_SERVICE';

/**
 * Событие для отправки. Канал доставки (e-mail, в будущем WhatsApp)
 * выбирается внутри модуля: вызывающий описывает ЧТО произошло,
 * а не КАК это доставить.
 */
export type NotificationEvent =
  | { type: 'EMAIL_VERIFICATION'; to: string; locale: Locale; link: string }
  /**
   * Ссылка восстановления пароля. Исход доставки вызывающему не сообщается
   * иначе, чем через лог: «письмо не ушло» в ответе API само было бы
   * признаком существования аккаунта (ARCHITECTURE §6.5).
   */
  | { type: 'PASSWORD_RESET'; to: string; locale: Locale; link: string }
  | { type: 'REQUEST_SUBMITTED'; to: string; locale: Locale; requestNumber: number }
  | {
      type: 'REQUEST_NEEDS_INFO';
      to: string;
      locale: Locale;
      requestNumber: number;
      comment: string;
    }
  | { type: 'QUOTE_READY'; to: string; locale: Locale; requestNumber: number }
  /**
   * Новое сообщение в обсуждении заявки. Письмо уходит на КАЖДОЕ сообщение —
   * так решил заказчик; исключение одно: автору его собственного сообщения
   * письма нет. `byStaff` выбирает адресата и формулировку: написал
   * сотрудник — пишем клиенту, написал клиент — пишем на общий ящик.
   */
  | {
      type: 'REQUEST_COMMENT';
      to: string;
      locale: Locale;
      requestNumber: number;
      byStaff: boolean;
      comment: string;
    }
  | {
      type: 'DECISION_MADE';
      to: string;
      locale: Locale;
      requestNumber: number;
      result: DecisionResult;
    }
  /**
   * Посетитель чата оставил контакты — это лид (docs/CHAT.md §6). Уходит
   * менеджеру на `MANAGER_EMAIL` и, если настроен, в Telegram. Переписка
   * целиком не передаётся: только первый вопрос и ссылка в админку.
   */
  | {
      type: 'CHAT_LEAD';
      to: string;
      locale: Locale;
      name: string;
      phone: string;
      email: string;
      question: string;
      adminLink: string;
    }
  /**
   * Посетитель чата попросил живого человека. Контакты могут быть пустыми:
   * позвать человека можно и не оставив их, и менеджеру важнее узнать об
   * этом сразу, чем получить заполненную карточку.
   */
  | {
      type: 'CHAT_HANDOFF';
      to: string;
      locale: Locale;
      name: string;
      phone: string;
      question: string;
      adminLink: string;
    }
  /**
   * Письмо сотруднику с временным паролем: при создании (`STAFF_INVITE`) и
   * при выпуске нового (`STAFF_TEMP_PASSWORD`). Единственное место, куда
   * попадает открытый пароль (решение заказчика 7а.2). Тело таких писем
   * модуль в лог не пишет ни при успехе, ни при отказе канала; Telegram их не
   * принимает.
   */
  | {
      type: 'STAFF_INVITE' | 'STAFF_TEMP_PASSWORD';
      /** Почта самого сотрудника. */
      to: string;
      locale: Locale;
      fullName: string;
      /** Название роли пишется на языке письма. */
      role: UserRole;
      /** Логин для входа: та же почта. */
      login: string;
      temporaryPassword: string;
      /** В письме датой и временем по Еревану. */
      expiresAt: Date;
      /** `${APP_URL}/login` */
      loginLink: string;
    };

export type NotificationEventType = NotificationEvent['type'];

/**
 * Итог отправки. Наружу уходит только факт: приняли сообщение или нет.
 * Какой канал сработал, что именно ответил провайдер и почему отказал —
 * внутреннее дело модуля, в публичный тип это не попадает.
 */
export interface NotificationDelivery {
  /**
   * `true` — хотя бы один канал принял сообщение к доставке.
   * `false` — не ушло никуда: вызывающий обязан сказать об этом
   * пользователю, а не отвечать «письмо отправлено».
   */
  accepted: boolean;
  /**
   * Текст отказа провайдера, если сообщение не принял ни один канал. Только
   * для лога вызывающего (чужая ошибка попадает в лог дословно,
   * docs/INCIDENTS.md); в ответ API не отдаётся.
   */
  error?: string;
}

export interface NotificationsPublicService {
  /**
   * Отправляет событие. Исключение канала наружу не выходит — вместо него
   * возвращается `{ accepted: false }`: доставка не роняет бизнес-операцию,
   * но и не притворяется успешной. Вызывать только ПОСЛЕ коммита транзакции.
   */
  send(event: NotificationEvent): Promise<NotificationDelivery>;
}
