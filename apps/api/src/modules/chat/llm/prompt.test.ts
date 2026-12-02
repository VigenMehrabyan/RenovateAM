import { describe, expect, it } from 'vitest';
import { ESTIMATE_VALIDITY_DAYS, MAX_AREA_SQM, MIN_AREA_SQM } from '@renovateam/pricing-core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PASSWORD_RESET_TTL_MS,
  RESEND_COOLDOWN_MS,
  RESEND_DAILY_LIMIT,
  VERIFICATION_TTL_MS,
} from '../../auth/auth.service';
import { MAX_FILES_PER_REQUEST, MAX_FILE_SIZE } from '../../files/files.service';
import { MAX_REQUESTS_PER_WINDOW, REQUEST_WINDOW_MS } from '../../requests/requests.service';
import { CHAT_ENTRIES } from '../knowledge/entries';
import { OFF_TOPIC_REPLY, SITE_GUIDE } from '../knowledge/site-guide';
import { CHAT_TOOLS, ESTIMATE_TOOL_NAME, OFF_TOPIC_TOOL_NAME } from './estimate-tool';
import { MAX_HISTORY, allFacts, buildRequest, buildSystemPrompt } from './prompt';

/**
 * Промпт — такой же контракт, как HTTP-ответ: модель видит ровно то, что
 * здесь собрано, и ничего больше.
 */
describe('запрос к модели', () => {
  const question = 'сколько стоит ремонт за квадратный метр';

  describe('факты', () => {
    it('модель получает всю базу знаний, а не только темы, найденные по ключевым словам', () => {
      // Вопрос мимо ключей («Гюмри») раньше оставлял модель без темы о
      // географии; теперь в промпте все темы базы.
      const prompt = buildSystemPrompt(allFacts(CHAT_ENTRIES, 'RU'), 'RU');

      for (const entry of CHAT_ENTRIES) {
        expect(prompt, entry.id).toContain(entry.answer.ru);
      }
    });

    it('ответы берутся на языке сессии', () => {
      const price = CHAT_ENTRIES.find((entry) => entry.id === 'price_per_sqm');

      expect(allFacts(CHAT_ENTRIES, 'RU').find((fact) => fact.id === 'price_per_sqm')?.answer).toBe(
        price?.answer.ru,
      );
      expect(allFacts(CHAT_ENTRIES, 'HY').find((fact) => fact.id === 'price_per_sqm')?.answer).toBe(
        price?.answer.hy,
      );
    });

    it('справочник сайта в промпте: регистрация, почта, пароль, заявка', () => {
      const prompt = buildSystemPrompt(allFacts(CHAT_ENTRIES, 'RU'), 'RU');

      expect(prompt).toContain(SITE_GUIDE);
      for (const topic of [
        'Регистрация',
        'Подтверждение почты',
        'Забыли пароль',
        'Заявка сметчику',
      ]) {
        expect(SITE_GUIDE).toContain(topic);
      }
    });
  });

  describe('системный промпт', () => {
    const prompt = buildSystemPrompt(allFacts(CHAT_ENTRIES, 'RU'), 'RU');

    it('отвечает о ремонте свободно, а не по теме зовёт инструмент «не по теме»', () => {
      expect(prompt).toContain('любой вопрос о ремонте');
      expect(prompt).toContain(OFF_TOPIC_TOOL_NAME);
      expect(prompt).toMatch(/погода, программный код/);
    });

    it('числа — только наши: факты, справочник, калькулятор, слова посетителя', () => {
      expect(prompt).toContain('Любое число в ответе');
      expect(prompt).toContain(ESTIMATE_TOOL_NAME);
      expect(prompt).toContain('В общих советах о ремонте числа не называй');
      expect(prompt).toContain('Позвать человека');
    });

    it('расчёт: примерно, с допущениями и просьбой уточнить; дизайнерский проект без цены', () => {
      expect(prompt).toContain('примерная предварительная оценка');
      expect(prompt).toContain('assumedByDefault');
      expect(prompt).toContain('попроси уточнить');
      expect(prompt).toContain('MANUAL_REVIEW');
      expect(prompt).toContain('Цену сам не считай');
    });

    it('география — Армения, без противоречия базе знаний', () => {
      // Прежний промпт говорил «в Ереване», а база — «по всей Армении».
      expect(prompt).toContain('в Армении');
      expect(prompt).not.toContain('в Ереване');
    });

    it('называет язык разговора и правило армянской латиницы', () => {
      expect(buildSystemPrompt([], 'HY')).toContain('Язык этого разговора: армянский');
      expect(prompt).toContain('армянским письмом');
    });
  });

  describe('реплики и инструменты', () => {
    it('последняя реплика — вопрос посетителя, инструменты — калькулятор и «не по теме»', () => {
      const request = buildRequest({ question, locale: 'RU', facts: [], history: [] });

      expect(request.messages.at(-1)).toEqual({ role: 'user', content: question });
      expect(request.tools).toBe(CHAT_TOOLS);
    });

    it('приветствие бота в начале истории отбрасывается: первой обязана быть реплика посетителя', () => {
      const request = buildRequest({
        question,
        locale: 'RU',
        facts: [],
        history: [
          { role: 'assistant', content: 'Здравствуйте!' },
          { role: 'user', content: 'привет' },
          { role: 'assistant', content: 'Слушаю вас.' },
        ],
      });

      expect(request.messages[0]).toEqual({ role: 'user', content: 'привет' });
    });

    it('в контекст уходит не больше шести последних реплик плюс вопрос', () => {
      const history = Array.from({ length: 10 }, (_, index) => ({
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `реплика ${index}`,
      }));
      const request = buildRequest({ question, locale: 'RU', facts: [], history });

      expect(request.messages.length).toBeLessThanOrEqual(MAX_HISTORY + 1);
      expect(request.messages.at(-2)).toEqual({ role: 'assistant', content: 'реплика 9' });
    });
  });
});

/**
 * Справочник сайта говорит от лица компании, и его числа проходят проверку на
 * выдумку как «наши». Поэтому каждое из них обязано совпадать с кодом:
 * поменяли правило на сайте — этот тест краснеет, пока справочник не
 * исправлен, и бот не рассказывает посетителю устаревшие сроки.
 */
describe('справочник сайта совпадает с кодом', () => {
  const cases: Array<[string, string]> = [
    ['ссылка подтверждения почты', `${VERIFICATION_TTL_MS / 3_600_000} часа`],
    ['ссылка восстановления пароля', `${PASSWORD_RESET_TTL_MS / 60_000} минут`],
    ['повторное письмо подтверждения', `раза в ${RESEND_COOLDOWN_MS / 1000} секунд`],
    ['размер файла', `до ${MAX_FILE_SIZE / 1024 / 1024} МБ`],
    ['число файлов', `не больше ${MAX_FILES_PER_REQUEST} файлов`],
    ['повторных писем в сутки', `не больше ${RESEND_DAILY_LIMIT} писем в сутки`],
    ['заявок в час', `не больше ${MAX_REQUESTS_PER_WINDOW} в час`],
    ['срок действия расчёта', `действует ${ESTIMATE_VALIDITY_DAYS} дней`],
    ['площадь', `от ${MIN_AREA_SQM} до ${MAX_AREA_SQM} м²`],
  ];

  it.each(cases)('%s', (_label, phrase) => {
    expect(SITE_GUIDE).toContain(phrase);
  });
});

/**
 * Часть правил сайта живёт не в константах сервера, а в текстах интерфейса:
 * срок ответа сметчика, длина комментария, правила пароля. Справочник обязан
 * говорить то же, что видит посетитель на экране.
 */
describe('справочник сайта совпадает с текстами интерфейса', () => {
  const ru = JSON.parse(
    readFileSync(join(__dirname, '../../../../../web/src/i18n/locales/ru.json'), 'utf8'),
  ) as {
    landing: { heroStatus: string };
    result: { designer: { text: string } };
    request: { new: { commentHint: string } };
    auth: { fields: { passwordHint: string } };
  };

  it('окно заявок — ровно час', () => {
    expect(REQUEST_WINDOW_MS).toBe(60 * 60 * 1000);
  });

  it.each([
    ['срок ответа сметчика', '1-2 рабочих дня', () => ru.landing.heroStatus],
    ['смета дизайнерского пакета', '2 рабочих дней', () => ru.result.designer.text],
    ['длина комментария', '2000 символов', () => ru.request.new.commentHint],
    ['правила пароля', 'Не короче 8 символов', () => ru.auth.fields.passwordHint],
  ])('%s', (_label, phrase, screen) => {
    expect(screen()).toContain(phrase);
    expect(SITE_GUIDE.toLowerCase()).toContain(phrase.toLowerCase());
  });
});

describe('без «нейросетевых» знаков', () => {
  // Модель подражает тексту, который видит: если в промпте и справочнике
  // стоят длинные тире, они появятся и в ответах.
  const AI_PUNCTUATION = /[—–…·→“”]/;

  it('ни в системном промпте, ни в справочнике сайта, ни во фразе «не по теме»', () => {
    const prompt = buildSystemPrompt(allFacts(CHAT_ENTRIES, 'RU'), 'RU');
    expect(prompt.split('\n').filter((line) => AI_PUNCTUATION.test(line))).toEqual([]);
    expect(Object.values(OFF_TOPIC_REPLY).filter((text) => AI_PUNCTUATION.test(text))).toEqual([]);
  });

  it('промпт просит не ставить тире и многоточие одним знаком', () => {
    expect(buildSystemPrompt([], 'RU')).toContain('Не ставь длинное и среднее тире');
  });
});
