import { describe, expect, it } from 'vitest';
import { DEFAULT_RATE_SET, calculateEstimate, type RateSet } from '@renovateam/pricing-core';
import {
  CHAT_TOOLS,
  ESTIMATE_DEFAULTS,
  ESTIMATE_TOOL_NAME,
  OFF_TOPIC_TOOL_NAME,
  runEstimateTool,
} from './estimate-tool';

/**
 * Калькулятор как инструмент модели (docs/CHAT.md §8.6).
 *
 * Главное свойство: вилка в чате — та же, что на сайте, потому что считает
 * её тот же `pricing-core` по тем же ставкам. Модель только называет
 * параметры.
 */
const RATES: RateSet = { ...DEFAULT_RATE_SET, versionId: 'v-test' };

function parse(content: string): Record<string, unknown> {
  return JSON.parse(content) as Record<string, unknown>;
}

describe('калькулятор для модели', () => {
  it('только площадь: остальное по умолчанию, вилка как на сайте и допущения перечислены', () => {
    const result = runEstimateTool({ areaSqm: 80 }, RATES);
    const body = parse(result.content);

    expect(result.isError).toBe(false);
    // Пример из README: 80 м², квартира под ключ, стандарт, новостройка, до 3 м.
    expect(body).toMatchObject({ status: 'OK', amountMinAmd: 4_080_000, amountMaxAmd: 5_520_000 });
    expect(body.assumedByDefault).toEqual([
      'квартира',
      'ремонт под ключ',
      'стандартный пакет',
      'новостройка',
      'потолки до 3 м',
    ]);
    expect(body.validityDays).toBe(30);
  });

  it('названные параметры учитываются, а сумма совпадает с калькулятором сайта до драма', () => {
    const named = {
      objectType: 'HOUSE',
      condition: 'SECONDARY_WITH_DEMOLITION',
      ceilingHeight: 'FROM_3M',
    } as const;
    const body = parse(runEstimateTool({ areaSqm: 50, ...named }, RATES).content);
    const site = calculateEstimate({ ...ESTIMATE_DEFAULTS, ...named, areaSqm: 50 }, RATES);
    if (site.needsManualReview) throw new Error('стандартный пакет не уходит на ручной расчёт');

    expect(body.amountMinAmd).toBe(site.amountMin);
    expect(body.amountMaxAmd).toBe(site.amountMax);
    expect(body.assumedByDefault).toEqual(['ремонт под ключ', 'стандартный пакет']);
  });

  it('считает по переданным ставкам, а не по заводским: смена ставки в админке видна в чате', () => {
    const raised: RateSet = { ...RATES, baseRateAmd: 70_000 };
    const body = parse(runEstimateTool({ areaSqm: 80 }, raised).content);

    // 80 × 70 000 = 5 600 000 → 4 760 000 … 6 440 000.
    expect(body).toMatchObject({ amountMinAmd: 4_760_000, amountMaxAmd: 6_440_000 });
  });

  it('незнакомое значение параметра не ломает расчёт: берётся умолчание и попадает в допущения', () => {
    const body = parse(runEstimateTool({ areaSqm: 80, objectType: 'VILLA' }, RATES).content);

    expect(body.status).toBe('OK');
    expect(body.assumedByDefault).toContain('квартира');
  });

  it('дизайнерский пакет: ни одной суммы, только ручной расчёт', () => {
    const result = runEstimateTool({ areaSqm: 80, finishPackage: 'DESIGNER' }, RATES);
    const body = parse(result.content);

    expect(result.isError).toBe(false);
    expect(body.status).toBe('MANUAL_REVIEW');
    expect(body).not.toHaveProperty('amountMinAmd');
    expect(body).not.toHaveProperty('amountMaxAmd');
  });

  it('площадь строкой с запятой понимается', () => {
    const body = parse(runEstimateTool({ areaSqm: '50,5' }, RATES).content);
    expect(body).toMatchObject({ status: 'OK', areaSqm: 50.5 });
  });

  it('площадь с пробелом в разрядах и с единицами понимается', () => {
    expect(parse(runEstimateTool({ areaSqm: '1 000' }, RATES).content)).toMatchObject({
      status: 'OK',
      areaSqm: 1000,
    });
    expect(parse(runEstimateTool({ areaSqm: '50 м²' }, RATES).content)).toMatchObject({
      status: 'OK',
      areaSqm: 50,
    });
  });

  it('перевод строки и пробел без группы из трёх цифр — не разряды', () => {
    expect(parse(runEstimateTool({ areaSqm: '50\n2' }, RATES).content)).toMatchObject({
      areaSqm: 50,
    });
    expect(parse(runEstimateTool({ areaSqm: '50 2' }, RATES).content)).toMatchObject({
      areaSqm: 50,
    });
  });

  it('площади нет — ошибка, а не расчёт по выдуманной площади', () => {
    // «0x32» — не 50: Number() понимает шестнадцатеричную запись, разбор — нет.
    for (const input of [
      {},
      { areaSqm: 'много' },
      { areaSqm: 0 },
      { areaSqm: '0x32' },
      null,
      'строка',
    ]) {
      const result = runEstimateTool(input, RATES);
      expect(result.isError).toBe(true);
      expect(parse(result.content).status).toBe('AREA_REQUIRED');
    }
  });

  it('площадь вне 10–1000 м² — ошибка с границами, которые можно назвать посетителю', () => {
    const result = runEstimateTool({ areaSqm: 5 }, RATES);

    expect(result.isError).toBe(true);
    expect(parse(result.content)).toEqual({
      status: 'AREA_OUT_OF_RANGE',
      minAreaSqm: 10,
      maxAreaSqm: 1000,
    });
  });

  describe('описание инструментов', () => {
    it('два инструмента: калькулятор и «не по теме»', () => {
      expect(CHAT_TOOLS.map((tool) => tool.name)).toEqual([
        ESTIMATE_TOOL_NAME,
        OFF_TOPIC_TOOL_NAME,
      ]);
    });

    it('«не по теме» требует язык сообщения: ru, hy или en', () => {
      const schema = CHAT_TOOLS[1]!.input_schema as {
        required: string[];
        properties: Record<string, { enum?: readonly string[] }>;
      };
      expect(schema.required).toEqual(['language']);
      expect(schema.properties.language?.enum).toEqual(['ru', 'hy', 'en']);
    });

    it('у калькулятора обязательна только площадь, значения параметров — как в форме сайта', () => {
      const schema = CHAT_TOOLS[0]!.input_schema as {
        required: string[];
        properties: Record<string, { enum?: string[] }>;
      };

      expect(schema.required).toEqual(['areaSqm']);
      expect(schema.properties.objectType?.enum).toEqual(['APARTMENT', 'HOUSE']);
      expect(schema.properties.workScope?.enum).toEqual(['TURNKEY', 'FINISHING', 'ROUGH']);
      expect(schema.properties.finishPackage?.enum).toEqual(['STANDARD', 'DESIGNER']);
      expect(schema.properties.condition?.enum).toEqual([
        'NEW_BUILDING',
        'SECONDARY_WITH_DEMOLITION',
      ]);
      expect(schema.properties.ceilingHeight?.enum).toEqual(['UP_TO_3M', 'FROM_3M']);
    });
  });
});
