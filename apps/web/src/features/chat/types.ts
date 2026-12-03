/**
 * Типы контракта модуля `chat` (docs/CHAT.md §3.1, §4, §5).
 *
 * Общего пакета типов в репозитории нет (как и для остального API —
 * см. `lib/api-types.ts`), поэтому фронт держит собственное объявление,
 * повторяющее таблицы контракта один в один. Бэкенд делается параллельно:
 * эти типы — то, против чего написан виджет, и единственное место, где
 * форму ответа сервера нужно править, если контракт изменится.
 */
import type { ApiLocale } from '@/i18n';

/** Кнопка действия под ответом бота (§3.1). */
export type ChatActionKind = 'ESTIMATE' | 'REQUEST' | 'PORTFOLIO' | 'CALL' | 'HUMAN';

export const CHAT_ACTION_KINDS: readonly ChatActionKind[] = [
  'ESTIMATE',
  'REQUEST',
  'PORTFOLIO',
  'CALL',
  'HUMAN',
];

/** Ответ бота. Одинаков во всех четырёх эндпоинтах диалога (§5.1). */
export interface ChatReply {
  /** Уже на языке сессии: виджет не переводит ответы бота. */
  text: string;
  /** Тема базы знаний или служебный id (`greeting`, `fallback`, …). */
  entryId: string;
  /** Максимум две кнопки. */
  actions: ChatActionKind[];
  /** Готовые реплики-подсказки, максимум три. */
  suggestions: string[];
  /** `true` → виджет показывает форму контактов внутри ленты. */
  needsContacts: boolean;
}

/** `POST /chat/sessions` → `201`. */
export interface ChatSessionCreated {
  sessionId: string;
  locale: ApiLocale;
  reply: ChatReply;
}

/** `POST /chat/sessions/:id/{messages,contacts,handoff}` → `200`. */
export interface ChatReplyResponse {
  reply: ChatReply;
}

export interface ChatContactsPayload {
  name: string;
  email: string;
  phone: string;
}

/* --------------------------------- админка --------------------------------- */

export type ChatRole = 'VISITOR' | 'BOT';

/**
 * Строка списка лидов (§5.2: имя, телефон, почта, время, первый вопрос, флаги).
 *
 * Имена полей — ровно те, что отдаёт сервер (`ChatLeadRow` в
 * `apps/api/src/modules/chat/public/index.ts`): `name`, `phone`, `email`.
 * Прежде здесь стояли `contactName`/`contactPhone`/`contactEmail`, сервер их
 * не присылал, и админка показывала у каждого лида «не указано».
 */
export interface AdminChatSessionRow {
  id: string;
  locale: ApiLocale;
  name: string | null;
  email: string | null;
  phone: string | null;
  /** Первый вопрос посетителя — по нему менеджер понимает, о чём разговор. */
  firstQuestion: string | null;
  handoffRequested: boolean;
  handled: boolean;
  lastMessageAt: string;
  createdAt: string;
}

/**
 * Конверт списка. Контракт §5.2 фиксирует только параметры запроса
 * (`handled`, `page`, `perPage`) и состав строки, но не форму конверта;
 * здесь взят тот же конверт, что у очереди заявок (`AdminQueueResponse`),
 * с именем страницы из контракта чата — `perPage`. Разойдётся с бэкендом —
 * правится в одном месте, здесь.
 */
export interface AdminChatSessionsResponse {
  items: AdminChatSessionRow[];
  total: number;
  page: number;
  perPage: number;
}

/**
 * Чем получен ответ бота (docs/CHAT.md §8.4): `KEYWORDS` — поиском по базе
 * знаний, `MODEL` — языковой моделью по нашим фактам, `MODEL_FAILED` — модель
 * отвечала, но ответ забракован и показан ответ из базы.
 */
export type ChatAnswerSource = 'KEYWORDS' | 'MODEL' | 'MODEL_FAILED';

export interface AdminChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  entryId: string | null;
  /** `null` — реплика посетителя или ответ бота, записанный до появления ИИ. */
  answerSource: ChatAnswerSource | null;
  createdAt: string;
}

/** Разговор целиком: строка списка, страница начала разговора и сообщения. */
export interface AdminChatSessionView extends AdminChatSessionRow {
  pageUrl: string | null;
  messages: AdminChatMessage[];
}

/* ----------------------- массовое удаление лидов (§3.3) ---------------------- */

export interface ChatLeadsFilter {
  /** Не задан: все лиды списка. */
  handled?: boolean;
}

export type ChatBulkBody = { ids: string[] } | { filter: ChatLeadsFilter; expectedTotal: number };

export type ChatPreviewBody = { ids: string[] } | { filter: ChatLeadsFilter };

export interface ChatLeadsPreview {
  total: number;
  /** Не обработано. */
  unhandled: number;
  /** Просили позвать человека и не обработаны. */
  handoffUnhandled: number;
}

/* ------------------------- вид ленты (не контракт) ------------------------- */

/**
 * Сообщение в ленте виджета. Это не запись из §4, а то, что рисует лента:
 * у ответа бота рядом лежат его кнопки и подсказки, а у служебных строк
 * интерфейса (ошибка отправки) роли «бот» нет вовсе.
 */
export interface ChatMessageView {
  /** Локальный id — ключ списка, с id сообщения на сервере не связан. */
  id: string;
  author: 'visitor' | 'bot';
  text: string;
  entryId?: string;
  actions?: ChatActionKind[];
  suggestions?: string[];
}
