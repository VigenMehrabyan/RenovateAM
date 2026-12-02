import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DATABASE_AVAILABLE,
  createClient,
  createStaff,
  createTestContext,
  seedRates,
  url,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';
import { CHAT_ENTRIES } from '../src/modules/chat/knowledge/entries';
import { OFF_TOPIC_REPLY, SITE_GUIDE } from '../src/modules/chat/knowledge/site-guide';
import { ESTIMATE_TOOL_NAME, OFF_TOPIC_TOOL_NAME } from '../src/modules/chat/llm/estimate-tool';
import { CHAT_LLM_PROVIDER, LlmError } from '../src/modules/chat/llm/provider';
import type {
  LlmContentBlock,
  LlmProvider,
  LlmRequest,
  LlmResponse,
} from '../src/modules/chat/llm/provider';
import type { TestContext } from './harness';

/**
 * Ответы чат-бота языковой моделью (docs/CHAT.md §8).
 *
 * Провайдер здесь — заглушка: ни одного обращения к api.anthropic.com в
 * прогоне тестов быть не должно, и ключ для этого не нужен.
 *
 * Дневной лимит выставлен маленьким (3), чтобы проверять его вставкой трёх
 * строк, а не трёхсот.
 */
const DAILY_LIMIT = 3;

/** Текст темы, по которой идут почти все вопросы в этом файле. */
const PRICE_ENTRY = CHAT_ENTRIES.find((entry) => entry.id === 'price_per_sqm');
const PRICE_QUESTION = 'сколько стоит ремонт за квадратный метр';

interface Reply {
  text: string;
  entryId: string;
  actions: string[];
  suggestions: string[];
  needsContacts: boolean;
}

/**
 * Провайдер-заглушка: запоминает запросы (копией на момент вызова — сервис
 * дописывает историю в тот же объект) и отвечает тем, что ему велели.
 * `script` задаёт очередь ответов для разговора с вызовом инструмента.
 */
class StubProvider implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private queue: LlmResponse[] = [];
  behaviour: (request: LlmRequest) => Promise<LlmResponse> = () =>
    Promise.reject(new Error('поведение заглушки не задано'));

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(structuredClone(request));
    const scripted = this.queue.shift();
    if (scripted) return scripted;
    return this.behaviour(request);
  }

  answers(text: string): void {
    this.queue = [];
    this.behaviour = () => Promise.resolve(textResponse(text));
  }

  script(...responses: LlmResponse[]): void {
    this.queue = [...responses];
  }

  fails(error: Error): void {
    this.queue = [];
    this.behaviour = () => Promise.reject(error);
  }

  clear(): void {
    this.requests.length = 0;
    this.queue = [];
  }
}

function textResponse(text: string): LlmResponse {
  return { stopReason: 'end_turn', content: [{ type: 'text', text }] };
}

function toolCall(name: string, input: Record<string, unknown>, id = 'toolu_1'): LlmResponse {
  return {
    stopReason: 'tool_use',
    content: [
      { type: 'thinking', thinking: '', signature: `sig-${id}` },
      { type: 'tool_use', id, name, input },
    ],
  };
}

/** Переменные окружения ставятся до сборки графа: конфигурация читается один раз. */
function withEnv(values: Record<string, string>): () => void {
  const saved = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

describe.skipIf(!DATABASE_AVAILABLE)('чат-бот: ответы моделью (интеграция)', () => {
  let context: TestContext;
  let restoreEnv: () => void;
  const provider = new StubProvider();

  beforeAll(async () => {
    restoreEnv = withEnv({
      CHAT_LLM_ENABLED: 'true',
      // Ключ намеренно непохожий на настоящий: провайдер подменён, и уйти
      // в сеть этому значению некуда.
      ANTHROPIC_API_KEY: 'stub-key-not-a-real-one',
      CHAT_LLM_DAILY_LIMIT: String(DAILY_LIMIT),
    });
    context = await createTestContext({
      overrides: [{ token: CHAT_LLM_PROVIDER, value: provider }],
    });
  });

  afterAll(async () => {
    await context.close();
    restoreEnv();
  });

  beforeEach(async () => {
    await context.reset();
    provider.clear();
    provider.answers('Базовая ставка у нас 60 000 драм за квадратный метр.');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startSession(): Promise<string> {
    const response = await context
      .http()
      .post(url('/chat/sessions'))
      .send({ locale: 'RU' })
      .expect(201);
    return (response.body as { sessionId: string }).sessionId;
  }

  async function sendMessage(sessionId: string, text: string): Promise<Reply> {
    const response = await context
      .http()
      .post(url(`/chat/sessions/${sessionId}/messages`))
      .send({ text })
      .expect(200);
    return (response.body as { reply: Reply }).reply;
  }

  /** Сообщения разговора в том виде, в котором они легли в базу. */
  async function storedMessages(sessionId: string) {
    const { rows } = await context.db.query<{
      role: string;
      text: string;
      answer_source: string | null;
    }>(
      `SELECT "role", "text", "answer_source" FROM "chat_messages"
        WHERE "session_id" = $1 ORDER BY "created_at"`,
      [sessionId],
    );
    return rows;
  }

  /** Строки «llm_fallback reason=…», которые ушли в лог. */
  function fallbackLog(warn: ReturnType<typeof vi.spyOn>): string[] {
    return warn.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith('llm_fallback'));
  }

  /**
   * Причина отката из строки лога.
   *
   * Строка не сравнивается целиком: после причины в ней идёт ответ
   * Anthropic («invalid_request_error: model: …»), который в тестах
   * задаётся заглушкой и к делу не относится.
   */
  function fallbackReasons(warn: ReturnType<typeof vi.spyOn>): string[] {
    return fallbackLog(warn).map((line) => line.split(' ').slice(0, 2).join(' '));
  }

  function spyOnWarn() {
    return vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  }

  // --- удачный ответ -------------------------------------------------------

  it('ответ модели попадает посетителю, кнопки и тема остаются от движка', async () => {
    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    expect(reply.text).toBe('Базовая ставка у нас 60 000 драм за квадратный метр.');
    // Тема и кнопки — решение детерминированного движка, а не модели.
    expect(reply.entryId).toBe('price_per_sqm');
    expect(reply.actions).toEqual(PRICE_ENTRY?.actions);
    expect(reply.needsContacts).toBe(false);

    expect(await storedMessages(sessionId)).toEqual([
      expect.objectContaining({ role: 'BOT', answer_source: 'KEYWORDS' }),
      expect.objectContaining({ role: 'VISITOR', answer_source: null }),
      expect.objectContaining({ role: 'BOT', answer_source: 'MODEL' }),
    ]);
  });

  it('промпт содержит всю базу знаний и справочник сайта', async () => {
    const sessionId = await startSession();
    await sendMessage(sessionId, PRICE_QUESTION);

    const request = provider.requests[0]!;
    // Вся база, а не темы, найденные по ключевым словам: гарантия к вопросу
    // о цене не относится, но модель отвечает свободно и должна её знать.
    for (const entry of CHAT_ENTRIES) {
      expect(request.system, entry.id).toContain(entry.answer.ru);
    }
    expect(request.system).toContain(SITE_GUIDE);
    expect(request.tools.map((tool) => tool.name)).toEqual([
      ESTIMATE_TOOL_NAME,
      OFF_TOPIC_TOOL_NAME,
    ]);

    // Последняя реплика — вопрос посетителя, первая — он же: приветствие бота
    // в начало контекста не попадает.
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: PRICE_QUESTION });
    expect(request.messages[0]!.role).toBe('user');
  });

  // --- калькулятор и «не по теме» -----------------------------------------

  it('«50 квадратов»: вилка от калькулятора по ставкам из базы, кнопки на калькулятор и заявку', async () => {
    // Ставка в базе не заводская: так видно, что чат считает по базе, а не
    // по умолчаниям pricing-core. 50 × 70 000 = 3 500 000 → 2 975 000 … 4 025 000.
    await seedRates(context.db, { base_rate_amd: 70_000 });
    const answer =
      'Для квартиры 50 м² под ключ ориентир — от 2 975 000 до 4 025 000 драм. Это примерная ' +
      'оценка: если у вас дом или вторичка, скажите — пересчитаю точнее.';
    provider.script(toolCall(ESTIMATE_TOOL_NAME, { areaSqm: 50 }), textResponse(answer));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'примерно 50 квадратов');

    // Длинное тире модели посетитель не видит: на сайте только дефис.
    expect(reply.text).toBe(
      'Для квартиры 50 м² под ключ ориентир - от 2 975 000 до 4 025 000 драм. Это примерная ' +
        'оценка: если у вас дом или вторичка, скажите - пересчитаю точнее.',
    );
    expect(reply.entryId).toBe('calculate_for_me');
    expect(reply.actions).toEqual(['ESTIMATE', 'REQUEST']);
    expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('MODEL');

    // Модели ушёл результат калькулятора, посчитанный по ставке из базы.
    const results = provider.requests[1]!.messages.at(-1)!.content as LlmContentBlock[];
    expect(JSON.parse(results[0]!.content as string)).toMatchObject({
      status: 'OK',
      amountMinAmd: 2_975_000,
      amountMaxAmd: 4_025_000,
    });
  });

  it('сумма по заводской ставке при другой ставке в базе — выдумка: ответ бракуется', async () => {
    // Модель «по памяти» назвала вилку по 60 000, а калькулятор считал по 70 000.
    await seedRates(context.db, { base_rate_amd: 70_000 });
    const warn = spyOnWarn();
    provider.script(
      toolCall(ESTIMATE_TOOL_NAME, { areaSqm: 50 }),
      textResponse('Ориентир — от 2 550 000 до 3 450 000 драм.'),
    );

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'примерно 50 квадратов');

    expect(reply.text).not.toContain('2 550 000');
    expect(fallbackLog(warn)).toContain('llm_fallback reason=numbers');
    expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('MODEL_FAILED');
  });

  it('не по теме: фиксированная фраза, подсказки тем, а модель зовётся один раз', async () => {
    provider.script({
      stopReason: 'tool_use',
      content: [{ type: 'tool_use', id: 'toolu_w', name: OFF_TOPIC_TOOL_NAME, input: {} }],
    });

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'какая завтра погода');

    expect(reply.text).toBe(OFF_TOPIC_REPLY.ru);
    expect(reply.text.startsWith('Данный запрос не по теме')).toBe(true);
    expect(reply.entryId).toBe('off_topic');
    expect(reply.actions).toEqual([]);
    expect(reply.suggestions.length).toBeGreaterThan(0);
    expect(provider.requests).toHaveLength(1);
    expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('MODEL');
  });

  it('армянский латиницей в русской сессии — фраза на армянском: язык называет модель', async () => {
    provider.script({
      stopReason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'toolu_lat', name: OFF_TOPIC_TOOL_NAME, input: { language: 'hy' } },
      ],
    });

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'vaghy inch exanak klini?');

    expect(reply.text).toBe(OFF_TOPIC_REPLY.hy);
    // Подсказки тем — на том же языке, что и фраза, а не на языке сессии.
    const labels = (language: 'ru' | 'hy') => CHAT_ENTRIES.map((entry) => entry.label[language]);
    expect(reply.suggestions.length).toBeGreaterThan(0);
    for (const suggestion of reply.suggestions) {
      expect(labels('hy')).toContain(suggestion);
      expect(labels('ru')).not.toContain(suggestion);
    }
    // И сессия запомнила армянский: следующие служебные ответы пойдут на нём.
    const { rows } = await context.db.query<{ locale: string }>(
      `SELECT "locale" FROM "chat_sessions" WHERE "id" = $1`,
      [sessionId],
    );
    expect(rows[0]!.locale).toBe('HY');
  });

  it('ставок в базе нет — посетитель получает ответ, а не 500, и вопрос сохранён', async () => {
    await context.db.query(`UPDATE "rate_versions" SET "is_active" = FALSE`);
    const answer = 'Сейчас посчитать не получится, нажмите «Позвать человека».';
    provider.script(toolCall(ESTIMATE_TOOL_NAME, { areaSqm: 50 }), textResponse(answer));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'примерно 50 квадратов');

    expect(reply.text).toBe(answer);
    expect(reply.actions).not.toContain('ESTIMATE');
    const messages = await storedMessages(sessionId);
    expect(messages.map((row) => row.role)).toEqual(['BOT', 'VISITOR', 'BOT']);
    expect(messages[1]!.text).toBe('примерно 50 квадратов');
  });

  it('прямой ответ модели снимает подсказки переспроса движка', async () => {
    // На «сколько стоит под ключ» движок переспрашивает «цена или под ключ?»;
    // модель ответила прямо — кнопки-варианты под ответом были бы невпопад.
    provider.answers('Под ключ базовая ставка — 60 000 драм за м², итог зависит от параметров.');

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'сколько стоит под ключ');

    expect(reply.entryId).toBe('clarify');
    expect(reply.suggestions).toEqual([]);
  });

  it('не по теме по-армянски — фраза на армянском', async () => {
    provider.script({
      stopReason: 'tool_use',
      content: [{ type: 'tool_use', id: 'toolu_h', name: OFF_TOPIC_TOOL_NAME, input: {} }],
    });

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'ինչ եղանակ է վաղը');

    expect(reply.text).toBe(OFF_TOPIC_REPLY.hy);
  });

  it('разговор уходит модели для связности: предыдущие реплики видны', async () => {
    const sessionId = await startSession();
    await sendMessage(sessionId, PRICE_QUESTION);
    await sendMessage(sessionId, 'а гарантия есть');

    expect(provider.requests).toHaveLength(2);
    const contents = provider.requests[1]!.messages.map((message) => message.content);
    expect(contents).toContain(PRICE_QUESTION);
    expect(contents.at(-1)).toBe('а гарантия есть');
  });

  it('ключ API в логи не попадает', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = spyOnWarn();
    const sessionId = await startSession();
    await sendMessage(sessionId, PRICE_QUESTION);

    const lines = [...log.mock.calls, ...warn.mock.calls].map((call) => String(call[0]));
    for (const line of lines) {
      expect(line).not.toContain('stub-key-not-a-real-one');
      expect(line).not.toContain('ФАКТЫ');
    }
  });

  // --- защита от выдумки ---------------------------------------------------

  it('число, которого нет в фактах, бракует ответ: отдан детерминированный, в логе numbers', async () => {
    const warn = spyOnWarn();
    provider.answers('Ставка 60 000 драм, а сделаем всё за 14 дней.');

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    // Посетитель видит ровно прежний ответ по ключевым словам.
    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(reply.entryId).toBe('price_per_sqm');
    expect(fallbackLog(warn)).toContain('llm_fallback reason=numbers');

    // К модели обращались — это видно в истории и считается в дневной лимит.
    const messages = await storedMessages(sessionId);
    expect(messages.at(-1)!.answer_source).toBe('MODEL_FAILED');
    expect(messages.at(-1)!.text).toBe(PRICE_ENTRY?.answer.ru);
  });

  it('число из вопроса посетителя выдумкой не считается', async () => {
    provider.answers('Для 75 м² считаем по базовой ставке 60 000 драм за метр.');

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, 'сколько стоит ремонт 75 метров');

    expect(reply.text).toBe('Для 75 м² считаем по базовой ставке 60 000 драм за метр.');
  });

  it('ответ длиннее предела бракуется', async () => {
    const warn = spyOnWarn();
    provider.answers('Очень длинно. '.repeat(100));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(fallbackLog(warn)).toContain('llm_fallback reason=too_long');
  });

  // --- откат при сбое ------------------------------------------------------

  it('провайдер упал — отдан детерминированный ответ, вопрос посетителя не потерян', async () => {
    const warn = spyOnWarn();
    provider.fails(new LlmError('http_500', 'Anthropic: HTTP 500'));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(fallbackReasons(warn)).toContain('llm_fallback reason=http_500');

    // Запрос посетителя сохранён вместе с ответом: сбой ИИ не теряет реплику.
    const messages = await storedMessages(sessionId);
    expect(messages.map((row) => row.role)).toEqual(['BOT', 'VISITOR', 'BOT']);
    expect(messages[1]!.text).toBe(PRICE_QUESTION);
    expect(messages[2]!.answer_source).toBe('MODEL_FAILED');
  });

  it('таймаут модели — такой же молчаливый откат', async () => {
    const warn = spyOnWarn();
    provider.fails(new LlmError('timeout', 'Anthropic: нет ответа за 8000 мс'));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(fallbackReasons(warn)).toContain('llm_fallback reason=timeout');
  });

  it('неожиданное исключение провайдера тоже не доходит до посетителя', async () => {
    const warn = spyOnWarn();
    provider.fails(new TypeError('fetch is not a function'));

    const sessionId = await startSession();
    const reply = await sendMessage(sessionId, PRICE_QUESTION);

    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(fallbackLog(warn)).toContain('llm_fallback reason=error');
  });

  it('вопрос мимо ключевых слов всё равно доходит до модели вместе с нужной темой', async () => {
    // Поиск по ключевым словам «Гюмри» не знает, но ответ у компании есть —
    // работаем по всей Армении. Раньше такой вопрос получал служебное «не
    // понял», хотя именно ради таких случаев модель и подключали.
    const sessionId = await startSession();
    provider.answers('Да, мы работаем по всей Армении, Гюмри не исключение.');
    const reply = await sendMessage(sessionId, 'вы работаете в Гюмри');

    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.system).toContain('Где вы работаете');
    expect(reply.text).toBe('Да, мы работаем по всей Армении, Гюмри не исключение.');
    expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('MODEL');
  });

  it('модель молчит — посетитель всё равно получает ответ движка', async () => {
    const warn = spyOnWarn();
    const sessionId = await startSession();
    provider.answers('');
    const reply = await sendMessage(sessionId, 'какая завтра погода');

    expect(reply.entryId).toBe('fallback');
    expect(reply.actions).toContain('HUMAN');
    expect(fallbackLog(warn)).toContain('llm_fallback reason=empty');
    expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('MODEL_FAILED');
  });

  // --- дневной лимит -------------------------------------------------------

  describe('дневной лимит', () => {
    /** Вписывает в разговор N «обращений к модели» за сегодня или за прошлое. */
    async function spend(sessionId: string, count: number, daysAgo = 0): Promise<void> {
      await context.db.query(
        `INSERT INTO "chat_messages" ("id", "session_id", "role", "text", "answer_source", "created_at")
         SELECT gen_random_uuid(), $1, 'BOT', 'потрачено', 'MODEL', now() - ($2 || ' days')::interval
           FROM generate_series(1, $3)`,
        [sessionId, String(daysAgo), count],
      );
    }

    it('лимит исчерпан — режим ключевых слов, модель не вызывается', async () => {
      const warn = spyOnWarn();
      const sessionId = await startSession();
      await spend(sessionId, DAILY_LIMIT);

      const reply = await sendMessage(sessionId, PRICE_QUESTION);

      expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
      expect(provider.requests).toHaveLength(0);
      expect(fallbackLog(warn)).toContain('llm_fallback reason=limit');
      // Отказ по лимиту не считается обращением: иначе исчерпанный лимит
      // продлевал бы себя сам до конца суток и дальше.
      expect((await storedMessages(sessionId)).at(-1)!.answer_source).toBe('KEYWORDS');
    });

    it('вчерашний расход в сегодняшний лимит не входит', async () => {
      const sessionId = await startSession();
      await spend(sessionId, DAILY_LIMIT * 2, 2);

      const reply = await sendMessage(sessionId, PRICE_QUESTION);

      expect(reply.text).toBe('Базовая ставка у нас 60 000 драм за квадратный метр.');
      expect(provider.requests).toHaveLength(1);
    });

    it('счёт ведётся по всем разговорам, а не по одному', async () => {
      const spender = await startSession();
      await spend(spender, DAILY_LIMIT);

      const another = await startSession();
      const reply = await sendMessage(another, PRICE_QUESTION);

      expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
      expect(provider.requests).toHaveLength(0);
    });
  });

  // --- админка -------------------------------------------------------------

  it('менеджер видит в разговоре, что ответ сгенерировала модель', async () => {
    const sessionId = await startSession();
    await sendMessage(sessionId, PRICE_QUESTION);

    const staff = await createStaff(context, UserRole.ESTIMATOR);
    const response = await context
      .http()
      .get(url(`/admin/chat/sessions/${sessionId}`))
      .set({ Authorization: `Bearer ${staff.accessToken}` })
      .expect(200);

    const body = response.body as {
      messages: Array<{ role: string; answerSource: string | null }>;
    };
    expect(body.messages.map((message) => message.answerSource)).toEqual([
      'KEYWORDS',
      null,
      'MODEL',
    ]);
  });
});

describe.skipIf(!DATABASE_AVAILABLE)('чат-бот: ИИ выключен (интеграция)', () => {
  let context: TestContext;
  let restoreEnv: () => void;
  const provider = new StubProvider();

  beforeAll(async () => {
    // Нормальный режим: так идут остальные тесты, локальная разработка и бой
    // без ключа. Провайдер в графе есть, но обращаться к нему никто не должен.
    restoreEnv = withEnv({ CHAT_LLM_ENABLED: 'false', ANTHROPIC_API_KEY: '' });
    context = await createTestContext({
      overrides: [{ token: CHAT_LLM_PROVIDER, value: provider }],
    });
  });

  afterAll(async () => {
    await context.close();
    restoreEnv();
  });

  beforeEach(async () => {
    await context.reset();
    provider.clear();
    provider.answers('Этого текста посетитель увидеть не должен.');
  });

  it('ответ в точности такой же, как без ИИ, и модель не вызывается', async () => {
    const start = await context
      .http()
      .post(url('/chat/sessions'))
      .send({ locale: 'RU' })
      .expect(201);
    const sessionId = (start.body as { sessionId: string }).sessionId;

    const response = await context
      .http()
      .post(url(`/chat/sessions/${sessionId}/messages`))
      .send({ text: PRICE_QUESTION })
      .expect(200);
    const reply = (response.body as { reply: Reply }).reply;

    expect(reply.text).toBe(PRICE_ENTRY?.answer.ru);
    expect(reply.entryId).toBe('price_per_sqm');
    expect(provider.requests).toHaveLength(0);

    const { rows } = await context.db.query<{ answer_source: string | null }>(
      `SELECT "answer_source" FROM "chat_messages" WHERE "session_id" = $1 ORDER BY "created_at"`,
      [sessionId],
    );
    expect(rows.map((row) => row.answer_source)).toEqual(['KEYWORDS', null, 'KEYWORDS']);
  });

  it('выключенный ИИ не мешает авторизованному посетителю', async () => {
    const user = await createClient(context);
    await context
      .http()
      .post(url('/chat/sessions'))
      .set({ Authorization: `Bearer ${user.accessToken}` })
      .send({ locale: 'RU' })
      .expect(201);
  });
});
