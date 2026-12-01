import { LlmError, type LlmProvider, type LlmRequest } from './provider';

/** Единственный эндпоинт, который нам нужен. */
export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';

/** Версия API передаётся заголовком и фиксируется в коде, а не в окружении. */
export const ANTHROPIC_VERSION = '2026-10-21';

/**
 * Таймаут обращения к модели.
 *
 * Восемь секунд: запрос идёт внутри HTTP-запроса посетителя, и дольше держать
 * его ответ нельзя — виджет показывает «печатает». Дольше ждать и незачем:
 * ответ на 2–4 предложения модель отдаёт за пару секунд, а всё, что
 * затянулось, скорее уже не приедет. По таймауту посетитель получает
 * детерминированный ответ и не узнаёт, что ИИ не успел.
 */
export const LLM_TIMEOUT_MS = 8000;

/**
 * Предел длины ответа модели в токенах.
 *
 * Просим 2–4 предложения, но режем и сверху: армянское письмо дробится на
 * токены заметно мельче русского, поэтому запас трёхкратный. Ответ длиннее
 * ~800 символов всё равно забракует проверка (`guard.ts`).
 */
export const LLM_MAX_TOKENS = 512;

/**
 * Провайдер Anthropic на штатном `fetch`.
 *
 * Без новых зависимостей: глобальные `fetch` и `AbortController` есть в Node
 * с 18-й версии, а SDK ради одного POST-запроса не нужен — так же, как в
 * канале Telegram (`notifications/channels/telegram.channel.ts`).
 *
 * Одна попытка, без ретраев. Повтор удваивал бы и задержку для посетителя,
 * и счёт за токены, а откат на поиск по ключевым словам всё равно даёт
 * приемлемый ответ — повторять нечего.
 *
 * `temperature` не передаётся намеренно: на свежих моделях этот параметр
 * вместе с остальными настройками выборки отвечает `400`.
 *
 * Ключ живёт только в поле объекта и уходит только в заголовок запроса:
 * ни в логе, ни в тексте исключений его нет.
 *
 * Представляемся заголовком `Authorization: Bearer`, а не `x-api-key`:
 * в версии API `2026-10-21` это основной способ, а `x-api-key` объявлен
 * устаревшим запасным. Ключи нового образца (`sk-ant-usr-…`) через него
 * получают `400`, и именно на этом мы потеряли вечер в проде.
 */
export class AnthropicProvider implements LlmProvider {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  async complete(request: LlmRequest): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
    try {
      const response = await this.post(request, controller.signal);
      if (!response.ok) {
        // Тело ошибки читаем — но только поля `error.type` и `error.message`.
        // Эха запроса в них нет (оно бывает в успешном ответе), зато есть
        // то единственное, что решает дело: почему именно отказано. Без
        // этого голый `http_400` в логе отправляет искать причину наугад.
        const detail = await describeError(response);
        throw new LlmError(
          `http_${response.status}`,
          `Anthropic: HTTP ${response.status}${detail}`,
        );
      }

      const payload = await this.parse(response);
      const text = extractText(payload);
      if (text === null || text.trim() === '') {
        throw new LlmError('empty', 'Anthropic: в ответе нет непустого блока type: "text"');
      }
      return text.trim();
    } finally {
      clearTimeout(timer);
    }
  }

  private async post(request: LlmRequest, signal: AbortSignal): Promise<Response> {
    try {
      return await fetch(ANTHROPIC_MESSAGES_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: LLM_MAX_TOKENS,
          system: request.system,
          messages: request.messages,
        }),
        signal,
      });
    } catch (error) {
      // AbortError по таймауту выглядит по-разному в разных рантаймах —
      // приводим к одной причине.
      if (error instanceof Error && error.name === 'AbortError') {
        throw new LlmError('timeout', `Anthropic: нет ответа за ${LLM_TIMEOUT_MS} мс`);
      }
      throw new LlmError('network', 'Anthropic: запрос не ушёл');
    }
  }

  private async parse(response: Response): Promise<unknown> {
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new LlmError('malformed', 'Anthropic: тело ответа не разбирается как JSON');
    }
  }
}

/** Максимум текста чужой ошибки в логе: строка лога не должна быть простынёй. */
const ERROR_DETAIL_LIMIT = 200;

/**
 * Короткое описание ошибки из тела ответа: `type` и `message`.
 *
 * Недоверчиво: тело может оказаться пустым, не-JSON или другой формы —
 * тогда возвращается пустая строка, и в логе остаётся один статус.
 */
export async function describeError(response: Response): Promise<string> {
  let payload: unknown;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    return '';
  }
  if (typeof payload !== 'object' || payload === null) return '';
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return '';

  const type = (error as { type?: unknown }).type;
  const message = (error as { message?: unknown }).message;
  const parts = [
    typeof type === 'string' ? type : null,
    typeof message === 'string' ? message : null,
  ]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(': ');

  return parts === '' ? '' : ` — ${parts.slice(0, ERROR_DETAIL_LIMIT)}`;
}

/**
 * Текст из ответа Anthropic: первый блок `content` с `type: "text"`.
 *
 * Разбор ручной и недоверчивый — это чужой JSON. Ни одного приведения типа
 * «на веру»: что не похоже на текстовый блок, то не текст, и провайдер
 * честно скажет `empty` вместо «undefined» в пузыре у посетителя.
 */
export function extractText(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const content = (payload as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;

  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const { type, text } = block as { type?: unknown; text?: unknown };
    if (type === 'text' && typeof text === 'string') return text;
  }
  return null;
}
