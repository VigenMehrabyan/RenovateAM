/**
 * Контракт провайдера языковой модели (docs/CHAT.md §8).
 *
 * Интерфейс отделён от реализации не ради абстракции вообще, а ради двух
 * конкретных вещей: в тестах провайдер подменяется заглушкой (настоящих
 * обращений к api.anthropic.com в прогоне быть не должно), а смена модели
 * или поставщика не задевает ни движок поиска, ни сервис чата.
 *
 * Ни интерфейс, ни реализация ничего не знают ни о базе знаний, ни о Prisma:
 * на вход системный промпт, реплики и описания инструментов, на выходе
 * блоки ответа модели как есть.
 */

/** DI-токен провайдера. `null` под этим токеном — ИИ выключен. */
export const CHAT_LLM_PROVIDER = 'CHAT_LLM_PROVIDER';

/**
 * Блок содержимого сообщения в формате Messages API.
 *
 * Тип намеренно открытый: кроме `text` и `tool_use` модель возвращает блоки
 * `thinking` (с подписью и, по умолчанию, пустым текстом). Их нельзя ни
 * разбирать, ни терять — при отправке результата инструмента ответ модели
 * возвращается ей целиком и без изменений.
 */
export interface LlmContentBlock {
  type: string;
  [key: string]: unknown;
}

/** Вызов инструмента моделью. */
export interface LlmToolUse {
  id: string;
  name: string;
  input: unknown;
}

/** Результат инструмента, который уходит модели следующей репликой. */
export interface LlmToolResultBlock extends LlmContentBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

/** Реплика разговора в том виде, в котором её принимает модель. */
export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string | LlmContentBlock[];
}

/** Описание инструмента, который модель может вызвать. */
export interface LlmTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** Запрос к модели: инструкция, разговор и доступные инструменты. */
export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
}

/** Ответ модели: почему она остановилась и что сказала. */
export interface LlmResponse {
  /** `end_turn`, `tool_use`, `max_tokens`, `refusal` и т. п. — как прислал API. */
  stopReason: string;
  content: LlmContentBlock[];
}

export interface LlmProvider {
  /**
   * Один запрос к модели.
   *
   * Любая неудача обращения — `LlmError` с машинной причиной: вызывающий код
   * обязан уметь откатиться на детерминированный ответ, а не разбирать
   * сообщения об ошибках глазами. Что делать с ответом (вызвать инструмент,
   * проверить текст) — решает вызывающий.
   */
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/**
 * Неудача обращения к модели.
 *
 * `reason` — короткая машинная причина для строки лога
 * (`timeout`, `http_500`, `network`, `malformed`): по ней видно,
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

/**
 * Текст ответа: все блоки `text` подряд.
 *
 * Разбор недоверчивый — это чужой JSON: что не похоже на текстовый блок, то
 * не текст. Блоки `thinking` текстом не считаются, даже если в них что-то есть.
 */
export function textOf(content: LlmContentBlock[]): string {
  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
    .trim();
}

/** Вызовы инструментов в ответе, в порядке появления. Блок без id или имени пропускается. */
export function toolUsesOf(content: LlmContentBlock[]): LlmToolUse[] {
  return content
    .filter(
      (block) =>
        block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string',
    )
    .map((block) => ({ id: block.id as string, name: block.name as string, input: block.input }));
}
