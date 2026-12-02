import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '@config';
import type { PricingPublicService } from '@modules/pricing/public';
import { DEFAULT_RATE_SET, type RateSet } from '@renovateam/pricing-core';
import { CHAT_ENTRIES } from '../knowledge/entries';
import { SITE_GUIDE } from '../knowledge/site-guide';
import { ChatLlmService, MAX_TOOL_ROUNDS, TURN_DEADLINE_MS } from './chat-llm.service';
import { ESTIMATE_TOOL_NAME, OFF_TOPIC_TOOL_NAME } from './estimate-tool';
import { MIN_MONEY_AMOUNT } from './guard';
import { allFacts } from './prompt';
import {
  LlmError,
  type LlmContentBlock,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
} from './provider';

/**
 * Цикл «модель — калькулятор — модель» (docs/CHAT.md §8.6).
 *
 * Модель здесь — заглушка с очередью ответов: настоящих обращений к
 * api.anthropic.com в прогоне нет. Запросы сохраняются копией на момент
 * вызова — сервис дописывает историю в тот же объект.
 */
class QueueProvider implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private readonly queue: Array<LlmResponse | Error> = [];

  then(...responses: Array<LlmResponse | Error>): this {
    this.queue.push(...responses);
    return this;
  }

  complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(structuredClone(request));
    const next = this.queue.shift();
    if (next === undefined) return Promise.reject(new Error('очередь ответов заглушки пуста'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }
}

const RATES: RateSet = { ...DEFAULT_RATE_SET, versionId: 'v-test' };

function text(value: string, stopReason = 'end_turn'): LlmResponse {
  return { stopReason, content: [{ type: 'text', text: value }] };
}

/** Ответ модели «зову калькулятор» — с блоком thinking, как у Claude Haiku 5.5. */
function callsEstimate(input: Record<string, unknown>, id = 'toolu_1'): LlmResponse {
  return {
    stopReason: 'tool_use',
    content: [
      { type: 'thinking', thinking: '', signature: `sig-${id}` },
      { type: 'tool_use', id, name: ESTIMATE_TOOL_NAME, input },
    ],
  };
}

describe('ответ моделью с калькулятором', () => {
  let provider: QueueProvider;
  let pricing: { getActiveRateSet: ReturnType<typeof vi.fn> };
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    provider = new QueueProvider();
    pricing = { getActiveRateSet: vi.fn(() => Promise.resolve(RATES)) };
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function service(options: { enabled?: boolean; dailyLimit?: number } = {}): ChatLlmService {
    const config = {
      chatLlm: {
        enabled: options.enabled ?? true,
        apiKey: 'stub',
        model: 'claude-haiku-5-5',
        dailyLimit: options.dailyLimit ?? 100,
      },
    } as AppConfig;
    return new ChatLlmService(config, pricing as unknown as PricingPublicService, provider);
  }

  function ask(question: string, history: LlmMessage[] = [], callsToday = 0) {
    return service().answer({
      question,
      locale: 'RU',
      facts: allFacts(CHAT_ENTRIES, 'RU'),
      history,
      callsToday,
    });
  }

  function reasons(): string[] {
    return warn.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith('llm_fallback'))
      .map((line) => line.split(' ').slice(0, 2).join(' '));
  }

  it('«50 квадратов»: модель зовёт калькулятор, вилка из результата проходит проверку', async () => {
    provider
      .then(callsEstimate({ areaSqm: 50 }))
      .then(
        text(
          'Для квартиры 50 м² под ключ ориентир — от 2 550 000 до 3 450 000 драм. ' +
            'Это предварительная оценка; если у вас дом или вторичка — скажите, пересчитаю.',
        ),
      );

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toEqual({
      status: 'ANSWER',
      text: expect.stringContaining('2 550 000') as unknown,
      usedEstimate: true,
    });
    expect(pricing.getActiveRateSet).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual([]);
  });

  it('посетитель видит ответ без длинного тире и многоточия одним знаком', async () => {
    provider
      .then(callsEstimate({ areaSqm: 50 }))
      .then(text('Ориентир — от 2 550 000 до 3 450 000 драм… Смета за 1–2 рабочих дня.'));

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toMatchObject({
      status: 'ANSWER',
      text: 'Ориентир - от 2 550 000 до 3 450 000 драм... Смета за 1-2 рабочих дня.',
    });
  });

  it('ответ модели возвращается ей целиком, с блоком thinking, а результат — с её id вызова', async () => {
    const first = callsEstimate({ areaSqm: 50 }, 'toolu_abc');
    provider.then(first).then(text('От 2 550 000 до 3 450 000 драм.'));

    await ask('примерно 50 квадратов');

    const second = provider.requests[1]!;
    expect(second.messages.at(-2)).toEqual({ role: 'assistant', content: first.content });
    const results = second.messages.at(-1)!.content as LlmContentBlock[];
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_abc' });
    expect(JSON.parse(results[0]!.content as string)).toMatchObject({
      amountMinAmd: 2_550_000,
      amountMaxAmd: 3_450_000,
    });
  });

  it('число сверх калькулятора и базы бракует ответ целиком: выдуманную скидку не пропустит', async () => {
    // 20 нет ни в базе, ни в справочнике, ни в расчёте. Предел проверки:
    // число, которое в базе есть («15 %» вилки, «50 %» предоплаты), она
    // пропустила бы и в чужом смысле — см. «Известные слабые места» в STATUS.
    provider
      .then(callsEstimate({ areaSqm: 50 }))
      .then(text('От 2 550 000 до 3 450 000 драм, а сейчас ещё скидка 20%.'));

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toEqual({ status: 'FALLBACK', reason: 'numbers', called: true });
    expect(reasons()).toEqual(['llm_fallback reason=numbers']);
  });

  it('без вызова калькулятора посчитанная моделью сумма — выдумка', async () => {
    provider.then(text('50 м² под ключ обойдутся примерно в 3 000 000 драм.'));

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toEqual({ status: 'FALLBACK', reason: 'numbers', called: true });
  });

  it('числа прошлых реплик разговора разрешены: «а почему так дорого?» после расчёта', async () => {
    provider.then(text('Вилка от 2 550 000 до 3 450 000 драм включает все работы под ключ.'));

    const outcome = await ask('а почему так дорого?', [
      { role: 'user', content: 'примерно 50 квадратов' },
      { role: 'assistant', content: 'Ориентир — от 2 550 000 до 3 450 000 драм.' },
    ]);

    expect(outcome).toMatchObject({ status: 'ANSWER', usedEstimate: false });
  });

  it('не по теме: модель зовёт off_topic, сервис отвечает фиксированной фразой без второго запроса', async () => {
    provider.then({
      stopReason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'toolu_x', name: OFF_TOPIC_TOOL_NAME, input: { language: 'ru' } },
      ],
    });

    const outcome = await ask('какая завтра погода в Ереване?');

    expect(outcome).toEqual({ status: 'OFF_TOPIC', language: 'ru' });
    expect(provider.requests).toHaveLength(1);
  });

  it('модель зацикливается на инструментах — откат после предела раундов', async () => {
    for (let index = 0; index <= MAX_TOOL_ROUNDS; index += 1) {
      provider.then(callsEstimate({ areaSqm: 50 + index }, `toolu_${index}`));
    }

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toEqual({ status: 'FALLBACK', reason: 'tool_loop', called: true });
    expect(provider.requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
  });

  it('вызов неизвестного инструмента — ошибка в результате, разговор продолжается', async () => {
    provider
      .then({
        stopReason: 'tool_use',
        content: [{ type: 'tool_use', id: 'toolu_q', name: 'search_web', input: {} }],
      })
      .then(text('Подскажу по ремонту, спрашивайте.'));

    const outcome = await ask('найди в интернете');

    expect(outcome).toMatchObject({ status: 'ANSWER', usedEstimate: false });
    const results = provider.requests[1]!.messages.at(-1)!.content as LlmContentBlock[];
    expect(results[0]).toMatchObject({ tool_use_id: 'toolu_q', is_error: true });
    // Чужой инструмент не уходит в калькулятор: ставки даже не запрашивались.
    expect(JSON.parse(results[0]!.content as string)).toEqual({ status: 'UNKNOWN_TOOL' });
    expect(pricing.getActiveRateSet).not.toHaveBeenCalled();
  });

  it('отказ модели и обрыв по длине — молчаливый откат', async () => {
    provider.then(text('', 'refusal'));
    expect(await ask('вопрос')).toEqual({ status: 'FALLBACK', reason: 'refusal', called: true });

    provider.then(text('', 'max_tokens'));
    expect(await ask('вопрос')).toEqual({ status: 'FALLBACK', reason: 'max_tokens', called: true });
  });

  it('провайдер упал после вызова калькулятора — откат с причиной провайдера', async () => {
    provider.then(callsEstimate({ areaSqm: 50 })).then(new LlmError('timeout', 'нет ответа'));

    expect(await ask('примерно 50 квадратов')).toEqual({
      status: 'FALLBACK',
      reason: 'timeout',
      called: true,
    });
  });

  it('срок ответа вышел между раундами — новый запрос к модели не начинается', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(TURN_DEADLINE_MS);
    provider.then(callsEstimate({ areaSqm: 50 })).then(text('не должен понадобиться'));

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toEqual({ status: 'FALLBACK', reason: 'timeout', called: true });
    expect(provider.requests).toHaveLength(1);
  });

  it('выключено и лимит — к модели не обращаемся', async () => {
    expect(
      await service({ enabled: false }).answer({
        question: 'вопрос',
        locale: 'RU',
        facts: allFacts(CHAT_ENTRIES, 'RU'),
        history: [],
        callsToday: 0,
      }),
    ).toEqual({ status: 'FALLBACK', reason: 'disabled', called: false });
    expect(await ask('вопрос', [], 100)).toEqual({
      status: 'FALLBACK',
      reason: 'limit',
      called: false,
    });
    expect(provider.requests).toHaveLength(0);
  });
  it('язык фразы «не по теме» называет модель; неизвестный язык — null, сервис возьмёт язык сессии', async () => {
    const offTopic = (input: unknown): LlmResponse => ({
      stopReason: 'tool_use',
      content: [{ type: 'tool_use', id: 'toolu_l', name: OFF_TOPIC_TOOL_NAME, input }],
    });
    provider.then(offTopic({ language: 'hy' }), offTopic({ language: 'fr' }), offTopic({}));

    expect(await ask('vaghy inch exanak klini?')).toEqual({ status: 'OFF_TOPIC', language: 'hy' });
    expect(await ask('quel temps')).toEqual({ status: 'OFF_TOPIC', language: null });
    expect(await ask('погода')).toEqual({ status: 'OFF_TOPIC', language: null });
  });

  it('числа справочника сайта разрешены: «ссылка действует 24 часа»', async () => {
    // 24 есть только в справочнике сайта, в базе знаний его нет.
    provider.then(text('Ссылка из письма действует 24 часа, потом можно запросить новую.'));

    expect(await ask('сколько действует ссылка подтверждения?')).toMatchObject({
      status: 'ANSWER',
    });
  });

  it('калькулятор вернул ошибку — кнопок расчёта не будет: usedEstimate ложь', async () => {
    provider.then(callsEstimate({})).then(text('Подскажите площадь квартиры в квадратных метрах.'));

    expect(await ask('сколько будет стоить?')).toEqual({
      status: 'ANSWER',
      text: 'Подскажите площадь квартиры в квадратных метрах.',
      usedEstimate: false,
    });
  });

  it('ставок в базе нет — калькулятор недоступен, ответ без цены, а не падение', async () => {
    pricing.getActiveRateSet.mockRejectedValueOnce(new Error('No active rate version'));
    provider
      .then(callsEstimate({ areaSqm: 50 }))
      .then(
        text('Сейчас посчитать не получится — нажмите «Позвать человека», и специалист поможет.'),
      );

    const outcome = await ask('примерно 50 квадратов');

    expect(outcome).toMatchObject({ status: 'ANSWER', usedEstimate: false });
    const results = provider.requests[1]!.messages.at(-1)!.content as LlmContentBlock[];
    expect(results[0]).toMatchObject({ tool_use_id: 'toolu_1', is_error: true });
    expect(JSON.parse(results[0]!.content as string)).toEqual({
      status: 'CALCULATOR_UNAVAILABLE',
    });
  });

  describe('дизайнерский пакет', () => {
    const history: LlmMessage[] = [
      { role: 'user', content: '80 квадратов' },
      { role: 'assistant', content: 'Ориентир — от 4 080 000 до 5 520 000 драм.' },
    ];

    it('сумма из прошлого расчёта стандартного пакета — брак', async () => {
      provider
        .then(callsEstimate({ areaSqm: 80, finishPackage: 'DESIGNER' }))
        .then(text('Дизайнерский проект на 80 м² — от 4 080 000 до 5 520 000 драм.'));

      expect(await ask('а если дизайнерский?', history)).toEqual({
        status: 'FALLBACK',
        reason: 'designer_amount',
        called: true,
      });
    });

    it('ставка из базы знаний тоже сумма — брак', async () => {
      provider
        .then(callsEstimate({ areaSqm: 80, finishPackage: 'DESIGNER' }))
        .then(text('Дизайнерский проект — от 60 000 драм за м², точнее скажет сметчик.'));

      expect(await ask('а если дизайнерский?', history)).toMatchObject({
        reason: 'designer_amount',
      });
    });

    // Каждое число этих ответов разрешено (3 и 60 есть в базе), и каждое
    // меньше MIN_MONEY_AMOUNT: сумму выдаёт слово или валюта рядом с числом.
    for (const answer of [
      'Дизайнерский проект на 80 м² — примерно 3 млн драм.',
      'Дизайнерский проект — от 60 тысяч драм за м².',
      'Դիզայներական նախագիծը՝ մոտ 60 հազար դրամ մ²-ի համար։',
      'A designer project is about 60k per m².',
      'Дизайнерский проект — от 60 драм за м².',
      'Designer project: from AMD 60 per m².',
    ]) {
      it(`сумма словом или с валютой — брак: «${answer}»`, async () => {
        provider.then(callsEstimate({ areaSqm: 80, finishPackage: 'DESIGNER' })).then(text(answer));

        expect(await ask('а если дизайнерский?', history)).toMatchObject({
          status: 'FALLBACK',
          reason: 'designer_amount',
        });
      });
    }

    it('без сумм — ответ проходит, площадь суммой не считается', async () => {
      provider
        .then(callsEstimate({ areaSqm: 1000, finishPackage: 'DESIGNER' }))
        .then(
          text('Дизайнерский проект на 1000 м² считает сметчик индивидуально, за 2 рабочих дня.'),
        );

      expect(await ask('а если дизайнерский на 1000 квадратов?', history)).toMatchObject({
        status: 'ANSWER',
        usedEstimate: true,
      });
      expect(MIN_MONEY_AMOUNT).toBeGreaterThan(1000);
    });
  });

  it('остановка не на ответе (pause_turn) — не готовый ответ, а откат', async () => {
    provider.then(text('полуфраза', 'pause_turn'));

    expect(await ask('вопрос')).toEqual({
      status: 'FALLBACK',
      reason: 'stop_pause_turn',
      called: true,
    });
  });

  it('ни системный промпт, ни база знаний не попадают ни в один уровень лога', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'debug', 'error', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(
        (message: unknown, ..._rest: unknown[]) => {
          lines.push(String(message));
        },
      );
    }
    provider
      .then(callsEstimate({ areaSqm: 50 }))
      .then(text('Ориентир — от 2 550 000 до 3 450 000 драм, а скидка 20%.'));

    await ask('примерно 50 квадратов');

    expect(lines.length).toBeGreaterThan(0);
    const price = CHAT_ENTRIES.find((entry) => entry.id === 'price_per_sqm')!.answer.ru;
    for (const line of lines) {
      expect(line).not.toContain('ФАКТЫ О КОМПАНИИ');
      expect(line).not.toContain('КАК УСТРОЕН САЙТ');
      // Начало, середина и конец: утечка хвоста промпта не прошла бы мимо.
      for (const secret of [SITE_GUIDE, price]) {
        const middle = Math.floor(secret.length / 2);
        expect(line).not.toContain(secret.slice(0, 40));
        expect(line).not.toContain(secret.slice(middle, middle + 40));
        expect(line).not.toContain(secret.slice(-40));
      }
      expect(line).not.toContain('stub');
    }
  });

  it('пределы цикла — такие, как записаны в docs/CHAT.md §8.6', () => {
    expect(MAX_TOOL_ROUNDS).toBe(2);
    expect(TURN_DEADLINE_MS).toBe(12_000);
  });
});
