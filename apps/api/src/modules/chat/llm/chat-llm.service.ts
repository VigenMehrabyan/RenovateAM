import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CONFIG, type AppConfig } from '@config';
import type { Locale } from '@db/enums';
import { rejectReason } from './guard';
import { buildRequest, type ChatFact } from './prompt';
import { CHAT_LLM_PROVIDER, LlmError, type LlmMessage, type LlmProvider } from './provider';

/**
 * Решение по ответу модели.
 *
 * `called` отвечает на денежный вопрос: обращались ли к модели на самом деле.
 * Отказ «выключено», «лимит» и «нет фактов» случается до запроса и в дневной
 * счётчик не попадает — иначе исчерпанный лимит продлевал бы себя сам.
 */
export type LlmOutcome =
  { status: 'ANSWER'; text: string } | { status: 'FALLBACK'; reason: string; called: boolean };

/**
 * Генерация ответа моделью по нашим фактам (docs/CHAT.md §8).
 *
 * Сервис ничего не знает ни о базе, ни о HTTP: факты, историю и дневной счёт
 * ему передают. Он отвечает ровно на один вопрос — можно ли показать
 * посетителю текст модели, — и при любом сомнении отвечает «нет».
 *
 * Посетитель никогда не видит ошибку ИИ: наружу уходит либо годный текст,
 * либо отказ, по которому чат отдаёт свой прежний детерминированный ответ.
 */
@Injectable()
export class ChatLlmService {
  private readonly logger = new Logger(ChatLlmService.name);

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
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
    // Ни одной похожей темы: придумать ответ модели было бы не из чего, а
    // служебный «не понял вопрос» с кнопкой «позвать человека» у нас уже есть.
    if (input.facts.length === 0) return this.skip('no_facts');

    let text: string;
    try {
      text = await this.provider.complete(
        buildRequest({
          question: input.question,
          locale: input.locale,
          facts: input.facts,
          history: input.history,
        }),
      );
    } catch (error) {
      // Причина и описание — из исключения провайдера. Описание пишем в лог:
      // в нём ответ Anthropic («не та модель», «нет средств», «неверный
      // заголовок»), и без него остаётся гадать по коду статуса.
      if (error instanceof LlmError) return this.fallback(error.reason, error.message);
      return this.fallback('error');
    }

    const reason = rejectReason(text, [...input.facts.map((fact) => fact.answer), input.question]);
    if (reason !== null) return this.fallback(reason);

    return { status: 'ANSWER', text: text.trim() };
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
