import {
  LlmError,
  type LlmContentBlock,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './provider';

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
 * Claude Haiku 5.5 думает перед ответом (адаптивное мышление включено по
 * умолчанию), и размышления входят в этот же предел: при 512 токенах модель
 * могла исчерпать его размышлением и не дойти до ответа (`max_tokens`).
 * Сам ответ — 2–5 предложений, его длину держит проверка (`guard.ts`).
 */
export const LLM_MAX_TOKENS = 2048;

/**
 * Насколько глубоко модель думает перед ответом.
 *
 * `low`: чат — короткие ответы по готовым фактам, а не задача на рассуждение;
 * меньше размышлений — быстрее ответ посетителю и дешевле запрос. Модель
 * сама решает, думать ли вообще, и на простых вопросах не думает.
 */
export const LLM_EFFORT = 'low';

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

  async complete(request: LlmRequest): Promise<LlmResponse> {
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
      return toResponse(await this.parse(response));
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
          // Системный промпт — база знаний и справочник сайта, одинаковые для
          // всех разговоров: помечаем его для кэша, и повторные запросы
          // читают его из кэша — быстрее и в десять раз дешевле.
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          messages: request.messages,
          tools: request.tools,
          output_config: { effort: LLM_EFFORT },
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
 * Ответ Anthropic в виде, который понимает сервис: причина остановки и блоки.
 *
 * Разбор недоверчивый — это чужой JSON. Блоки, не похожие на объект с полем
 * `type`, отбрасываются; остальные отдаются как есть, включая `thinking`:
 * их обязаны вернуть модели без изменений вместе с результатом инструмента.
 * Нет массива `content` — ответ считается испорченным (`malformed`).
 */
export function toResponse(payload: unknown): LlmResponse {
  if (typeof payload !== 'object' || payload === null) {
    throw new LlmError('malformed', 'Anthropic: тело ответа не объект');
  }
  const { content, stop_reason: stopReason } = payload as {
    content?: unknown;
    stop_reason?: unknown;
  };
  if (!Array.isArray(content)) {
    throw new LlmError('malformed', 'Anthropic: в ответе нет массива content');
  }
  const blocks = content.filter(
    (block): block is LlmContentBlock =>
      typeof block === 'object' &&
      block !== null &&
      typeof (block as { type?: unknown }).type === 'string',
  );
  return { stopReason: typeof stopReason === 'string' ? stopReason : 'unknown', content: blocks };
}
