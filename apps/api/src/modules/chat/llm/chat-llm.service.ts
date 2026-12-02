import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CONFIG, type AppConfig } from '@config';
import type { Locale } from '@db/enums';
import { PRICING_PUBLIC_SERVICE, type PricingPublicService } from '@modules/pricing/public';
import type { RateSet } from '@renovateam/pricing-core';
// Свой же справочник — через псевдоним: относительный «../knowledge/…»
// запрещён линтером. Тот же объект берёт и промпт: модель видит ровно то,
// числа чего проверка разрешает.
import { SITE_GUIDE } from '@modules/chat/knowledge/site-guide';
import {
  ESTIMATE_TOOL_NAME,
  OFF_TOPIC_LANGUAGES,
  OFF_TOPIC_TOOL_NAME,
  runEstimateTool,
} from './estimate-tool';
import { numbersIn, rejectReason } from './guard';
import { buildRequest, type ChatFact } from './prompt';
import {
  CHAT_LLM_PROVIDER,
  LlmError,
  textOf,
  toolUsesOf,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type LlmToolResultBlock,
} from './provider';

/**
 * Сколько раз за один ответ модель может вызвать инструменты.
 *
 * Обычный расчёт — один вызов калькулятора и ответ; второй раунд нужен, если
 * посетитель уточнил параметры и модель пересчитывает. Больше — уже
 * зацикливание, а посетитель ждёт: откатываемся на ответ движка.
 */
export const MAX_TOOL_ROUNDS = 2;

/**
 * Предел времени на весь ответ, после которого новый запрос к модели уже не
 * начинается. Каждый запрос ограничен своим таймаутом (`LLM_TIMEOUT_MS`), так
 * что худший случай — этот предел плюс один таймаут: прокси сайта столько
 * ждёт, а посетитель видит «печатает».
 */
export const TURN_DEADLINE_MS = 12_000;

/**
 * Наименьшее число, которое считается суммой в драмах. Площадь — до 1000 м²,
 * сроки и проценты — единицы и десятки; всё от десяти тысяч в ответе о ремонте
 * — деньги. Нужно для дизайнерского пакета: калькулятор сумм не отдал, и
 * никакой суммы в ответе быть не должно, даже разрешённой (60 000 из базы,
 * вилка стандартного пакета из прошлой реплики).
 */
export const MIN_MONEY_AMOUNT = 10_000;

/** Остановки модели, после которых ответ готов. Остальные — не ответ. */
const FINAL_STOP_REASONS = new Set(['end_turn', 'stop_sequence']);

export type OffTopicLanguage = (typeof OFF_TOPIC_LANGUAGES)[number];

/**
 * Решение по ответу модели.
 *
 * `called` отвечает на денежный вопрос: обращались ли к модели на самом деле.
 * Отказ «выключено» и «лимит» случается до запроса и в дневной счётчик не
 * попадает — иначе исчерпанный лимит продлевал бы себя сам.
 */
export type LlmOutcome =
  | { status: 'ANSWER'; text: string; usedEstimate: boolean }
  /** `language` — язык сообщения по мнению модели; `null` — не назвала или назвала не тот. */
  | { status: 'OFF_TOPIC'; language: OffTopicLanguage | null }
  | { status: 'FALLBACK'; reason: string; called: boolean };

/**
 * Генерация ответа моделью по нашим фактам и нашему калькулятору
 * (docs/CHAT.md §8).
 *
 * Сервис ничего не знает ни о базе разговоров, ни о HTTP: факты, историю и
 * дневной счёт ему передают. Он отвечает на один вопрос — что показать
 * посетителю: годный текст модели, «не по теме» или отказ, по которому чат
 * отдаёт свой прежний детерминированный ответ. При любом сомнении — отказ.
 *
 * Модели доступны два инструмента: калькулятор (`calculate_estimate`) и
 * «не по теме» (`off_topic`). Калькулятор считает сервер тем же
 * `pricing-core`, что и сайт; его числа добавляются к разрешённым — так бот
 * называет вилку и при этом не может выдумать цену.
 */
@Injectable()
export class ChatLlmService {
  private readonly logger = new Logger(ChatLlmService.name);

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PRICING_PUBLIC_SERVICE) private readonly pricing: PricingPublicService,
    // @Optional: когда ИИ выключен, провайдера в графе нет вовсе.
    @Optional()
    @Inject(CHAT_LLM_PROVIDER)
    private readonly provider: LlmProvider | null,
  ) {}

  /** Включён ли ИИ. Выключен — чат даже не собирает факты и историю. */
  get enabled(): boolean {
    return this.config.chatLlm.enabled && this.provider !== null;
  }

  get dailyLimit(): number {
    return this.config.chatLlm.dailyLimit;
  }

  async answer(input: {
    question: string;
    locale: Locale;
    facts: ChatFact[];
    history: LlmMessage[];
    /** Сколько обращений к модели уже было за текущие сутки. */
    callsToday: number;
  }): Promise<LlmOutcome> {
    if (!this.enabled || this.provider === null) return this.skip('disabled');
    if (input.callsToday >= this.dailyLimit) return this.skip('limit');
    if (input.facts.length === 0) return this.skip('no_facts');

    const request = buildRequest({
      question: input.question,
      locale: input.locale,
      facts: input.facts,
      history: input.history,
    });
    // Числа, которые модели разрешено назвать: из наших фактов, справочника
    // сайта, слов посетителя в этом разговоре и результатов калькулятора.
    const sources = [
      ...input.facts.map((fact) => fact.answer),
      SITE_GUIDE,
      input.question,
      ...input.history.map((message) => contentText(message)),
    ];
    const startedAt = Date.now();
    let usedEstimate = false;
    let manualReview = false;
    let rates: RateSet | null = null;

    for (let round = 0; ; round += 1) {
      if (round > 0 && Date.now() - startedAt >= TURN_DEADLINE_MS) {
        return this.fallback('timeout', 'ответ не уложился в срок между вызовами инструментов');
      }

      let response: LlmResponse;
      try {
        response = await this.provider.complete(request);
      } catch (error) {
        // Причина и описание — из исключения провайдера. Описание пишем в лог:
        // в нём ответ Anthropic («не та модель», «нет средств», «неверный
        // заголовок»), и без него остаётся гадать по коду статуса.
        if (error instanceof LlmError) return this.fallback(error.reason, error.message);
        return this.fallback('error');
      }

      if (response.stopReason === 'refusal') return this.fallback('refusal');
      if (response.stopReason === 'max_tokens') return this.fallback('max_tokens');

      const toolUses = toolUsesOf(response.content);
      const offTopic = toolUses.find((use) => use.name === OFF_TOPIC_TOOL_NAME);
      if (offTopic) {
        this.logger.log('llm_off_topic');
        return { status: 'OFF_TOPIC', language: offTopicLanguage(offTopic.input) };
      }

      if (toolUses.length > 0) {
        if (round >= MAX_TOOL_ROUNDS) return this.fallback('tool_loop');
        const results: LlmToolResultBlock[] = [];
        for (const use of toolUses) {
          if (use.name !== ESTIMATE_TOOL_NAME) {
            results.push(toolResult(use.id, JSON.stringify({ status: 'UNKNOWN_TOOL' }), true));
            continue;
          }
          try {
            rates ??= await this.pricing.getActiveRateSet();
          } catch {
            // Нет активной версии ставок или база не ответила. Посетитель не
            // должен получить 500 и потерять вопрос: модель узнаёт, что
            // калькулятор недоступен, и отвечает без цены.
            this.logger.warn(`llm_tool name=${use.name} error=rates_unavailable`);
            results.push(
              toolResult(use.id, JSON.stringify({ status: 'CALCULATOR_UNAVAILABLE' }), true),
            );
            continue;
          }
          const result = runEstimateTool(use.input, rates);
          usedEstimate ||= !result.isError;
          manualReview ||= result.content.includes('"status":"MANUAL_REVIEW"');
          sources.push(result.content);
          this.logger.log(`llm_tool name=${use.name} error=${result.isError}`);
          results.push(toolResult(use.id, result.content, result.isError));
        }
        // Ответ модели уходит обратно целиком и без изменений — вместе с
        // блоками thinking: иначе модель не узнает свой же вызов, а API
        // отклонит переписанную историю.
        request.messages.push({ role: 'assistant', content: response.content });
        request.messages.push({ role: 'user', content: results });
        continue;
      }

      if (!FINAL_STOP_REASONS.has(response.stopReason)) {
        return this.fallback(`stop_${response.stopReason}`);
      }
      const text = textOf(response.content);
      const reason = rejectReason(text, sources);
      if (reason !== null) return this.fallback(reason);
      // Дизайнерский пакет: калькулятор сумм не отдал — значит, суммы нет и в
      // ответе, даже если число где-то разрешено (§8.6).
      if (manualReview && numbersIn(text).some((number) => Number(number) >= MIN_MONEY_AMOUNT)) {
        return this.fallback('designer_amount');
      }
      return { status: 'ANSWER', text, usedEstimate };
    }
  }

  /**
   * Отказ без обращения к модели.
   *
   * «Выключено» пишется в debug, а не в warn: это нормальный режим работы, и
   * строка на каждое сообщение посетителя засоряла бы лог там, где ИИ просто
   * не включали.
   */
  private skip(reason: string): LlmOutcome {
    const line = `llm_fallback reason=${reason}`;
    if (reason === 'disabled') this.logger.debug(line);
    else this.logger.warn(line);
    return { status: 'FALLBACK', reason, called: false };
  }

  /** Отказ после обращения к модели: запрос был, деньги списаны. */
  private fallback(reason: string, detail?: string): LlmOutcome {
    const line = `llm_fallback reason=${reason}`;
    this.logger.warn(detail === undefined || detail === '' ? line : `${line} ${detail}`);
    return { status: 'FALLBACK', reason, called: true };
  }
}

function offTopicLanguage(input: unknown): OffTopicLanguage | null {
  const language = (input as { language?: unknown } | null)?.language;
  return OFF_TOPIC_LANGUAGES.find((known) => known === language) ?? null;
}

function toolResult(id: string, content: string, isError: boolean): LlmToolResultBlock {
  return {
    type: 'tool_result',
    tool_use_id: id,
    content,
    ...(isError ? { is_error: true } : {}),
  };
}

/** Текст реплики истории: строка как есть, у блоков — только текстовые. */
function contentText(message: LlmMessage): string {
  return typeof message.content === 'string' ? message.content : textOf(message.content);
}

/**
 * Начало текущих суток по UTC.
 *
 * Сутки считаются по UTC, а не по Еревану: лимит — это защита от перерасхода,
 * и ему важна воспроизводимость, а не совпадение с местной полуночью.
 * Переезд сервера в другую зону не должен менять момент сброса счётчика.
 */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
