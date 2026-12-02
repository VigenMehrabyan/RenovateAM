/**
 * Калькулятор как инструмент модели (docs/CHAT.md §8.6).
 *
 * Модель не считает цену сама: она называет параметры, а считает тот же
 * `pricing-core`, что и калькулятор на сайте, по той же активной версии
 * ставок из базы. Поэтому вилка в чате и на сайте совпадает до драма, а
 * числа результата — «наши» и проходят проверку на выдумку (`guard.ts`).
 *
 * Чистые функции: ни Nest, ни базы, ни сети. Ставки передаёт вызывающий.
 */
import {
  ESTIMATE_VALIDITY_DAYS,
  EstimateValidationError,
  MAX_AREA_SQM,
  MIN_AREA_SQM,
  calculateEstimate,
  type CeilingHeight,
  type EstimateInput,
  type FinishPackage,
  type ObjectType,
  type PropertyCondition,
  type RateSet,
  type WorkScope,
} from '@renovateam/pricing-core';
import type { LlmTool } from './provider';

export const ESTIMATE_TOOL_NAME = 'calculate_estimate';
export const OFF_TOPIC_TOOL_NAME = 'off_topic';

/**
 * Языки фразы «не по теме». Язык называет модель: вопрос не по теме не
 * содержит ключевых слов базы, и определитель языка по ключам для армянской
 * латиницы ошибается («vaghy inch exanak klini?» он считает русским по языку
 * сессии), а модель язык сообщения видит.
 */
export const OFF_TOPIC_LANGUAGES = ['ru', 'hy', 'en'] as const;

/** Параметр расчёта, кроме площади. */
type Parameter = Exclude<keyof EstimateInput, 'areaSqm'>;

/** Допустимые значения каждого параметра — те же, что в форме калькулятора. */
const VALUES: Readonly<Record<Parameter, readonly string[]>> = {
  objectType: ['APARTMENT', 'HOUSE'] satisfies ObjectType[],
  workScope: ['TURNKEY', 'FINISHING', 'ROUGH'] satisfies WorkScope[],
  finishPackage: ['STANDARD', 'DESIGNER'] satisfies FinishPackage[],
  condition: ['NEW_BUILDING', 'SECONDARY_WITH_DEMOLITION'] satisfies PropertyCondition[],
  ceilingHeight: ['UP_TO_3M', 'FROM_3M'] satisfies CeilingHeight[],
};

/**
 * Значения по умолчанию — самый частый случай и база ставки: квартира под
 * ключ, стандартный пакет, новостройка, потолки до 3 м. Решение заказчика:
 * бот считает сразу, а не допрашивает посетителя, и прямо говорит, что
 * взял по умолчанию.
 */
export const ESTIMATE_DEFAULTS: Readonly<Omit<EstimateInput, 'areaSqm'>> = {
  objectType: 'APARTMENT',
  workScope: 'TURNKEY',
  finishPackage: 'STANDARD',
  condition: 'NEW_BUILDING',
  ceilingHeight: 'UP_TO_3M',
};

/** Подписи значений — как в форме калькулятора (`ru.json` → `calculator.*`). */
const LABELS: Readonly<Record<string, string>> = {
  APARTMENT: 'квартира',
  HOUSE: 'частный дом',
  TURNKEY: 'ремонт под ключ',
  FINISHING: 'чистовая отделка',
  ROUGH: 'черновая отделка',
  STANDARD: 'стандартный пакет',
  DESIGNER: 'дизайнерский пакет',
  NEW_BUILDING: 'новостройка',
  SECONDARY_WITH_DEMOLITION: 'вторичка с демонтажом',
  UP_TO_3M: 'потолки до 3 м',
  FROM_3M: 'потолки от 3 м',
};

const PARAMETERS = Object.keys(VALUES) as Parameter[];

/** Результат инструмента в том виде, в котором он уходит модели. */
export interface EstimateToolResult {
  /** JSON для блока `tool_result`. Его же числа разрешены в ответе модели. */
  content: string;
  isError: boolean;
}

/**
 * Считает вилку по параметрам, которые назвала модель.
 *
 * Модель — чужой ввод: всё проверяется заново. Неизвестное значение
 * параметра не ломает расчёт, а заменяется значением по умолчанию и
 * попадает в список допущений — так же, как не названное вовсе.
 */
export function runEstimateTool(raw: unknown, rates: RateSet): EstimateToolResult {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const area = toArea(input.areaSqm);
  if (area === null) {
    return error({ status: 'AREA_REQUIRED', hint: 'Спросите у посетителя площадь в м².' });
  }

  const chosen = { ...ESTIMATE_DEFAULTS } as Record<Parameter, string>;
  const assumed: string[] = [];
  for (const parameter of PARAMETERS) {
    const value = input[parameter];
    if (typeof value === 'string' && VALUES[parameter].includes(value)) {
      chosen[parameter] = value;
    } else {
      assumed.push(LABELS[chosen[parameter]] as string);
    }
  }

  const estimateInput = { areaSqm: area, ...chosen } as EstimateInput;
  let result;
  try {
    result = calculateEstimate(estimateInput, rates);
  } catch (caught) {
    if (caught instanceof EstimateValidationError) {
      return error({
        status: 'AREA_OUT_OF_RANGE',
        minAreaSqm: MIN_AREA_SQM,
        maxAreaSqm: MAX_AREA_SQM,
      });
    }
    throw caught;
  }

  const parameters = PARAMETERS.map((parameter) => LABELS[chosen[parameter]] as string);
  if (result.needsManualReview) {
    // Дизайнерский пакет: сумм нет и в ответе модели быть не должно.
    return ok({
      status: 'MANUAL_REVIEW',
      areaSqm: area,
      parameters,
      note: 'Дизайнерский пакет по формуле не считается: смету подготовит сметчик в течение 2 рабочих дней. Никаких сумм не называть.',
    });
  }
  return ok({
    status: 'OK',
    areaSqm: area,
    parameters,
    assumedByDefault: assumed,
    amountMinAmd: result.amountMin,
    amountMaxAmd: result.amountMax,
    validityDays: ESTIMATE_VALIDITY_DAYS,
    note: 'Предварительная оценка. Точная стоимость — после замера.',
  });
}

/** Площадь из ввода модели: число или строка с числом; иначе `null`. */
function toArea(value: unknown): number | null {
  let number = NaN;
  if (typeof value === 'number') {
    number = value;
  } else if (typeof value === 'string') {
    // Ведущее число: «50», «50 м²», «1 000», «50,5». «0x32» и «много» числом
    // не считаются — разбор не доверяет Number() со всеми его форматами.
    // Разряды делит только пробел перед группой из трёх цифр: «50\n2» и
    // «50 2» — не 502.
    const match = /^\s*(\d{1,3}(?:[ \u00A0]\d{3})+(?!\d)|\d+)((?:[.,]\d+)?)/.exec(value);
    if (match) number = Number(match[1]!.replace(/[ \u00A0]/g, '') + match[2]!.replace(',', '.'));
  }
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) / 100 : null;
}

function ok(payload: Record<string, unknown>): EstimateToolResult {
  return { content: JSON.stringify(payload), isError: false };
}

function error(payload: Record<string, unknown>): EstimateToolResult {
  return { content: JSON.stringify(payload), isError: true };
}

/**
 * Инструменты, которые видит модель.
 *
 * Описания — часть промпта: по ним модель решает, когда звать инструмент.
 * Они фиксированы и не зависят от разговора — иначе сбивался бы кэш промпта.
 */
export const CHAT_TOOLS: LlmTool[] = [
  {
    name: ESTIMATE_TOOL_NAME,
    description:
      'Калькулятор RenovateAM: предварительная вилка стоимости ремонта по тем же ставкам, что на сайте. ' +
      'Вызывай, когда посетитель хочет узнать стоимость своего ремонта и известна площадь (в том числе из ' +
      'предыдущих реплик). Передавай только те параметры, которые посетитель назвал сам; остальные не ' +
      'придумывай — калькулятор возьмёт значения по умолчанию и перечислит их в assumedByDefault. ' +
      'Если посетитель уточнил параметры после расчёта — вызови снова с уточнёнными.',
    input_schema: {
      type: 'object',
      properties: {
        areaSqm: { type: 'number', description: 'Площадь объекта в квадратных метрах.' },
        objectType: {
          type: 'string',
          enum: VALUES.objectType,
          description: 'APARTMENT — квартира, HOUSE — частный дом.',
        },
        workScope: {
          type: 'string',
          enum: VALUES.workScope,
          description:
            'TURNKEY — под ключ, FINISHING — чистовая отделка, ROUGH — черновая отделка.',
        },
        finishPackage: {
          type: 'string',
          enum: VALUES.finishPackage,
          description: 'STANDARD — стандартный пакет, DESIGNER — дизайнерский проект.',
        },
        condition: {
          type: 'string',
          enum: VALUES.condition,
          description:
            'NEW_BUILDING — новостройка, SECONDARY_WITH_DEMOLITION — вторичка с демонтажом.',
        },
        ceilingHeight: {
          type: 'string',
          enum: VALUES.ceilingHeight,
          description: 'UP_TO_3M — потолки до 3 м, FROM_3M — от 3 м.',
        },
      },
      required: ['areaSqm'],
      additionalProperties: false,
    },
  },
  {
    name: OFF_TOPIC_TOOL_NAME,
    description:
      'Вызывай, когда сообщение посетителя не относится ни к ремонту, ни к услугам, ценам и сайту ' +
      'RenovateAM: погода, программный код, политика, рецепты, домашние задания и тому подобное. ' +
      'Текст ответа писать не нужно — его покажет сайт на языке, который ты укажешь.',
    input_schema: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          enum: OFF_TOPIC_LANGUAGES,
          description:
            'Язык сообщения посетителя: ru — русский, hy — армянский (в том числе латиницей), en — английский.',
        },
      },
      required: ['language'],
      additionalProperties: false,
    },
  },
];
