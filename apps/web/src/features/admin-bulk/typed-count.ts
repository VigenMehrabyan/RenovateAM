/**
 * Разбор числа, которое вводят для подтверждения удаления (К-П2.17).
 *
 * Число, а не слово: не зависит от языка и раскладки. Пробелы и разделители
 * разрядов отбрасываются («1 200», «1,200»), цифры других письменностей
 * (арабские, деванагари, полноширинные) приводятся к обычным.
 */

/** Нулевые цифры десятичных блоков, которые реально встречаются на клавиатурах. */
const DIGIT_ZEROS = [
  0x0030, // ASCII
  0x0660, // арабские
  0x06f0, // расширенные арабские (персидские)
  0x0966, // деванагари
  0x09e6, // бенгальские
  0x0e50, // тайские
  0xff10, // полноширинные
];

const SEPARATORS = /[\s\u00a0\u202f'.,_]/gu;

function digitValue(char: string): number | null {
  const code = char.codePointAt(0);
  if (code === undefined) return null;
  for (const zero of DIGIT_ZEROS) {
    if (code >= zero && code <= zero + 9) return code - zero;
  }
  return null;
}

/** Целое из введённой строки или `null`, если там не только цифры. */
export function parseTypedCount(input: string): number | null {
  const compact = input.replace(SEPARATORS, '');
  if (compact === '') return null;
  let value = 0;
  for (const char of compact) {
    const digit = digitValue(char);
    if (digit === null) return null;
    value = value * 10 + digit;
  }
  return value;
}
