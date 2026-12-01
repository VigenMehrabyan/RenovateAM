/**
 * Контракт провайдера языковой модели (docs/CHAT.md §8).
 *
 * Интерфейс отделён от реализации не ради абстракции вообще, а ради двух
 * конкретных вещей: в тестах провайдер подменяется заглушкой (настоящих
 * обращений к api.anthropic.com в прогоне быть не должно), а смена модели
 * или поставщика не задевает ни движок поиска, ни сервис чата.
 *
 * Ни интерфейс, ни реализация ничего не знают ни о базе знаний, ни о Prisma:
 * на вход системный промпт и реплики, на выходе текст.
 */

/** DI-токен провайдера. `null` под этим токеном — ИИ выключен. */
export const CHAT_LLM_PROVIDER = 'CHAT_LLM_PROVIDER';

/** Реплика разговора в том виде, в котором её принимает модель. */
export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Запрос к модели. `system` — инструкция, `messages` — разговор. */
export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
}

export interface LlmProvider {
  /**
   * Текст ответа модели.
   *
   * Любая неудача — `LlmError` с машинной причиной: вызывающий код обязан
   * уметь откатиться на детерминированный ответ, а не разбирать сообщения
   * об ошибках глазами.
   */
  complete(request: LlmRequest): Promise<string>;
}

/**
 * Неудача обращения к модели.
 *
 * `reason` — короткая машинная причина для строки лога
 * (`timeout`, `http_500`, `network`, `malformed`, `empty`): по ней видно,
 * что именно сломалось, и её не надо вытаскивать регуляркой из текста.
 */
export class LlmError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}
