/**
 * Распознавание ошибок Prisma без импорта рантайма клиента: модулям вне
 * репозиториев он запрещён линтером, а код ошибки нужен и сервисам.
 */
interface KnownPrismaError {
  code?: unknown;
  meta?: { code?: unknown } | null;
}

function codeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as KnownPrismaError).code;
  return typeof code === 'string' ? code : null;
}

/**
 * Нарушение внешнего ключа: строка, на которую ссылаемся, уже удалена.
 * P2003 у запросов клиента, P2010 с кодом PostgreSQL 23503 у сырого SQL.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  const code = codeOf(error);
  if (code === 'P2003') return true;
  if (code === 'P2010') return (error as KnownPrismaError).meta?.code === '23503';
  return false;
}

/** Записи для update/delete не нашлось. */
export function isRecordNotFound(error: unknown): boolean {
  return codeOf(error) === 'P2025';
}

/** Нарушение уникальности. */
export function isUniqueViolation(error: unknown): boolean {
  return codeOf(error) === 'P2002';
}
