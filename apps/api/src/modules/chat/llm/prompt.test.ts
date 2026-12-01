import { describe, expect, it } from 'vitest';
import { CHAT_ENTRIES } from '../knowledge/entries';
import {
  MAX_FACTS,
  MAX_HISTORY,
  MIN_FACTS,
  buildRequest,
  buildSystemPrompt,
  selectFacts,
} from './prompt';

/**
 * Промпт — такой же контракт, как HTTP-ответ: модель видит ровно то, что
 * здесь собрано, и ничего больше.
 */
describe('запрос к модели', () => {
  const question = 'сколько стоит ремонт за квадратный метр';

  describe('отбор фактов', () => {
    it('не больше пяти тем, самая близкая первой', () => {
      const facts = selectFacts(question, CHAT_ENTRIES, 'RU');

      expect(facts.length).toBeGreaterThan(0);
      expect(facts.length).toBeLessThanOrEqual(MAX_FACTS);
      expect(facts[0]!.id).toBe('price_per_sqm');
    });

    it('ответы берутся на языке сессии', () => {
      const price = CHAT_ENTRIES.find((entry) => entry.id === 'price_per_sqm');

      expect(selectFacts(question, CHAT_ENTRIES, 'RU')[0]!.answer).toBe(price?.answer.ru);
      expect(selectFacts(question, CHAT_ENTRIES, 'EN')[0]!.answer).toBe(price?.answer.en);
    });

    it('поиск не нашёл ничего — модель всё равно получает опорные темы', () => {
      // «Гюмри» не совпадает ни с одним ключом темы «География», но ответ у
      // нас есть: работаем по всей Армении. Раньше такой вопрос вообще не
      // доходил до модели и получал служебное «не понял».
      const facts = selectFacts('вы работаете в Гюмри', CHAT_ENTRIES, 'RU');

      expect(facts.length).toBe(MIN_FACTS);
      expect(facts.map((fact) => fact.id)).toContain('coverage_area');
    });

    it('опорные темы добираются после найденных, не вытесняя их', () => {
      const facts = selectFacts(question, CHAT_ENTRIES, 'RU');

      expect(facts[0]!.id).toBe('price_per_sqm');
      expect(facts.length).toBeGreaterThanOrEqual(MIN_FACTS);
      expect(new Set(facts.map((fact) => fact.id)).size).toBe(facts.length);
    });
  });

  describe('системный промпт', () => {
    it('содержит отобранные факты и не содержит лишних тем', () => {
      const facts = selectFacts(question, CHAT_ENTRIES, 'RU');
      const prompt = buildSystemPrompt(facts, 'RU');

      for (const fact of facts) {
        expect(prompt).toContain(fact.answer);
        expect(prompt).toContain(fact.topic);
      }

      // Любая тема, не попавшая в отбор, в промпте отсутствовать обязана:
      // иначе модель отвечает по всей базе, а проверка чисел пропускает
      // числа, которых посетителю никто не обещал.
      const selected = new Set(facts.map((fact) => fact.id));
      const skipped = CHAT_ENTRIES.filter((entry) => !selected.has(entry.id));
      expect(skipped.length).toBeGreaterThan(0);
      for (const entry of skipped) {
        expect(prompt).not.toContain(entry.answer.ru);
      }
    });

    it('запрещает выдумывать числа и велит признаваться в незнании', () => {
      const prompt = buildSystemPrompt(selectFacts(question, CHAT_ENTRIES, 'RU'), 'RU');

      expect(prompt).toContain('ФАКТЫ');
      expect(prompt).toMatch(/Нет числа в фактах/);
      expect(prompt).toMatch(/честно скажи, что этого не знаешь/);
      expect(prompt).toMatch(/армянским письмом/);
    });

    it('называет язык разговора', () => {
      expect(buildSystemPrompt([], 'HY')).toContain('армянский');
      expect(buildSystemPrompt([], 'EN')).toContain('английский');
    });
  });

  describe('реплики', () => {
    it('последняя реплика — вопрос посетителя', () => {
      const request = buildRequest({ question, locale: 'RU', facts: [], history: [] });

      expect(request.messages).toEqual([{ role: 'user', content: question }]);
    });

    it('приветствие бота в начале истории отбрасывается: первой обязана быть реплика посетителя', () => {
      const request = buildRequest({
        question,
        locale: 'RU',
        facts: [],
        history: [
          { role: 'assistant', content: 'Здравствуйте!' },
          { role: 'user', content: 'привет' },
          { role: 'assistant', content: 'Слушаю' },
        ],
      });

      expect(request.messages[0]).toEqual({ role: 'user', content: 'привет' });
      expect(request.messages).toHaveLength(3);
    });

    it('в контекст уходит не больше шести последних реплик плюс вопрос', () => {
      const history = Array.from({ length: 20 }, (_, index) => ({
        role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
        content: `реплика ${index}`,
      }));

      const request = buildRequest({ question, locale: 'RU', facts: [], history });

      expect(request.messages).toHaveLength(MAX_HISTORY + 1);
      expect(request.messages[0]!.content).toBe('реплика 14');
    });
  });
});
