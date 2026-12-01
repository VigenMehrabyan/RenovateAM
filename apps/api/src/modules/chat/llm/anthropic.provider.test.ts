import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_VERSION,
  AnthropicProvider,
  LLM_MAX_TOKENS,
  extractText,
} from './anthropic.provider';
import { LlmError } from './provider';

/**
 * Провайдер Anthropic.
 *
 * `fetch` подменяется заглушкой: настоящих обращений к api.anthropic.com
 * в прогоне тестов быть не должно ни одного.
 */
describe('провайдер Anthropic', () => {
  const realFetch = globalThis.fetch;
  const request = { system: 'инструкция', messages: [{ role: 'user' as const, content: 'цена?' }] };

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  function stubFetch(implementation: (url: string, init: RequestInit) => Promise<Response>): void {
    globalThis.fetch = vi.fn((url: unknown, init: unknown) =>
      implementation(String(url), init as RequestInit),
    ) as unknown as typeof fetch;
  }

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('запрос идёт по спецификации: адрес, заголовки и тело без temperature', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    stubFetch((url, init) => {
      seen = { url, init };
      return Promise.resolve(jsonResponse(200, { content: [{ type: 'text', text: 'ответ' }] }));
    });

    const text = await new AnthropicProvider('secret-key', 'claude-haiku-5-5').complete(request);
    expect(text).toBe('ответ');

    const call = seen as unknown as { url: string; init: RequestInit };
    expect(call.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(call.init.method).toBe('POST');
    expect(call.init.headers).toEqual({
      'x-api-key': 'secret-key',
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    });

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: LLM_MAX_TOKENS,
      system: 'инструкция',
      messages: [{ role: 'user', content: 'цена?' }],
    });
    // На свежих моделях temperature отвечает 400 — его не должно быть вовсе.
    expect('temperature' in body).toBe(false);
  });

  it('не-2xx — LlmError с причиной http_<статус>', async () => {
    stubFetch(() => Promise.resolve(jsonResponse(500, { error: { message: 'oops' } })));

    const error = await new AnthropicProvider('key', 'model').complete(request).catch((e) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).reason).toBe('http_500');
  });

  it('обрыв по таймауту — причина timeout', async () => {
    stubFetch(() => {
      const abort = new Error('The operation was aborted');
      abort.name = 'AbortError';
      return Promise.reject(abort);
    });

    const error = await new AnthropicProvider('key', 'model').complete(request).catch((e) => e);
    expect((error as LlmError).reason).toBe('timeout');
  });

  it('сеть не ответила — причина network, ключ в сообщении не появляется', async () => {
    stubFetch(() => Promise.reject(new Error('getaddrinfo ENOTFOUND')));

    const error = await new AnthropicProvider('secret-key', 'model')
      .complete(request)
      .catch((e) => e);
    expect((error as LlmError).reason).toBe('network');
    expect((error as Error).message).not.toContain('secret-key');
  });

  it('не-JSON в теле — причина malformed', async () => {
    stubFetch(() => Promise.resolve(new Response('<html>502</html>', { status: 200 })));

    const error = await new AnthropicProvider('key', 'model').complete(request).catch((e) => e);
    expect((error as LlmError).reason).toBe('malformed');
  });

  it('ответ без текстового блока — причина empty', async () => {
    stubFetch(() => Promise.resolve(jsonResponse(200, { content: [{ type: 'thinking' }] })));

    const error = await new AnthropicProvider('key', 'model').complete(request).catch((e) => e);
    expect((error as LlmError).reason).toBe('empty');
  });

  describe('разбор ответа', () => {
    it('берётся первый блок type: "text"', () => {
      expect(
        extractText({
          content: [
            { type: 'thinking', thinking: '…' },
            { type: 'text', text: 'ответ' },
          ],
        }),
      ).toBe('ответ');
    });

    it('чужая форма ответа не роняет разбор', () => {
      expect(extractText(null)).toBeNull();
      expect(extractText('строка')).toBeNull();
      expect(extractText({})).toBeNull();
      expect(extractText({ content: 'текст' })).toBeNull();
      expect(extractText({ content: [null, 42, { type: 'text' }] })).toBeNull();
    });
  });
});
