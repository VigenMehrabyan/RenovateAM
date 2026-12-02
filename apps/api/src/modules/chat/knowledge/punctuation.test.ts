import { describe, expect, it } from 'vitest';
import { DEFAULT_RATE_SET } from '@renovateam/pricing-core';
import { CHAT_TOOLS, runEstimateTool } from '../llm/estimate-tool';
import { CHAT_ENTRIES, SERVICE_ENTRIES } from './entries';
import { OFF_TOPIC_REPLY, SITE_GUIDE } from './site-guide';

/**
 * Без «нейросетевых» знаков во всём, что бот показывает посетителю или
 * читает сам (решение заказчика, декабрь 2026). Обходятся все строки базы
 * знаний на всех языках: ответы, подписи тем (кнопки-подсказки), служебные
 * реплики, включая приветствие, которое видит каждый посетитель.
 */
const AI_PUNCTUATION = /[—–…·→“”]/;

/** Все строки значения с путём до них. */
function strings(value: unknown, path: string): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value))
    return value.flatMap((item, index) => strings(item, `${path}[${index}]`));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, nested]) => strings(nested, `${path}.${key}`));
  }
  return [];
}

function offenders(value: unknown, path: string): string[] {
  return strings(value, path)
    .filter(([, text]) => AI_PUNCTUATION.test(text))
    .map(([where, text]) => `${where}: ${text}`);
}

describe('база знаний и инструменты без «нейросетевых» знаков', () => {
  it('ни в одной теме: ответы, подписи и названия на ru, hy и en', () => {
    // Ключевые слова поиска — служебные, их посетитель не видит.
    const visible = CHAT_ENTRIES.map(({ keywords: _keywords, ...rest }) => rest);
    expect(strings(visible, 'CHAT_ENTRIES').length).toBeGreaterThan(39 * 3);
    expect(offenders(visible, 'CHAT_ENTRIES')).toEqual([]);
  });

  it('ни в служебных репликах, включая приветствие', () => {
    expect(strings(SERVICE_ENTRIES, 'SERVICE_ENTRIES').length).toBeGreaterThan(3);
    expect(offenders(SERVICE_ENTRIES, 'SERVICE_ENTRIES')).toEqual([]);
  });

  it('ни в справочнике, ни во фразе «не по теме», ни в описаниях инструментов модели', () => {
    expect(offenders(SITE_GUIDE, 'SITE_GUIDE')).toEqual([]);
    expect(offenders(OFF_TOPIC_REPLY, 'OFF_TOPIC_REPLY')).toEqual([]);
    expect(offenders(CHAT_TOOLS, 'CHAT_TOOLS')).toEqual([]);
  });

  it('ни в результате калькулятора, который модель пересказывает', () => {
    for (const input of [{ areaSqm: 50 }, { areaSqm: 50, finishPackage: 'DESIGNER' }, {}]) {
      const { content } = runEstimateTool(input, { ...DEFAULT_RATE_SET, versionId: 'v' });
      expect(offenders(JSON.parse(content), 'result')).toEqual([]);
    }
  });
});
