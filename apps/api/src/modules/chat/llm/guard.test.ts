import { describe, expect, it } from 'vitest';
import { MAX_ANSWER_LENGTH, inventedNumbers, numbersIn, rejectReason } from './guard';

/**
 * Защита от выдумки — главная страховка всей затеи с ИИ: промпт модель может
 * и проигнорировать, а эта проверка механическая.
 */
describe('числа ответа модели', () => {
  describe('нормализация записи', () => {
    it('пробел и запятая внутри разрядов — одно и то же число', () => {
      expect(numbersIn('60 000 драм')).toEqual(['60000']);
      expect(numbersIn('60 000 драм')).toEqual(['60000']);
      expect(numbersIn('60,000 AMD')).toEqual(['60000']);
      expect(numbersIn('1 000 000')).toEqual(['1000000']);
    });

    it('дробная часть остаётся дробной: три цифры после запятой — тысячи, иначе дробь', () => {
      expect(numbersIn('1,5 года')).toEqual(['1.5']);
      expect(numbersIn('1.5 года')).toEqual(['1.5']);
      expect(numbersIn('2 500 кв. м')).toEqual(['2500']);
    });

    it('ведущие нули не делают число другим', () => {
      expect(numbersIn('099')).toEqual(['99']);
    });

    it('текст без чисел даёт пустой список', () => {
      expect(numbersIn('позвоните нам, мы всё расскажем')).toEqual([]);
    });
  });

  describe('что считается выдумкой', () => {
    const facts = ['Базовая ставка стандартного пакета — 60 000 драм за 1 м².'];

    it('число из фактов в другой записи — не выдумка', () => {
      expect(inventedNumbers('У нас 60,000 драм за 1 м².', facts)).toEqual([]);
    });

    it('число, которого в фактах нет, — выдумка', () => {
      expect(inventedNumbers('Выйдет примерно 45 000 драм.', facts)).toEqual(['45000']);
    });

    it('число из вопроса посетителя выдумкой не считается', () => {
      // «60 метров» назвал сам посетитель: повторить его площадь — не выдумка.
      expect(
        inventedNumbers('Для 80 м² это 60 000 драм.', [...facts, 'сколько стоит 80 метров']),
      ).toEqual([]);
    });
  });

  describe('решение о браке', () => {
    const facts = ['Базовая ставка — 60 000 драм за 1 м².'];

    it('годный ответ проходит', () => {
      expect(rejectReason('Базовая ставка у нас 60 000 драм за метр.', facts)).toBeNull();
    });

    it('пустой ответ — брак', () => {
      expect(rejectReason('   ', facts)).toBe('empty');
    });

    it('сочинение вместо 2–4 предложений — брак', () => {
      expect(rejectReason('а'.repeat(MAX_ANSWER_LENGTH + 1), facts)).toBe('too_long');
    });

    it('выдуманный срок — брак, даже если остальное верно', () => {
      expect(rejectReason('Ставка 60 000 драм, сделаем за 14 дней.', facts)).toBe('numbers');
    });
  });

  it('предел длины ответа — 1000 символов, как в docs/CHAT.md §8.3', () => {
    expect(MAX_ANSWER_LENGTH).toBe(1000);
  });
});
