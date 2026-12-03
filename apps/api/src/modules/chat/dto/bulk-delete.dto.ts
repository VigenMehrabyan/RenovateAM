import { Allow } from 'class-validator';
import { parseBulkSelection, readFilterObject, type ParsedSelection } from '@common/bulk/bulk';
import type { ApiErrorDetail } from '@common/errors/error-codes';

/**
 * Тело удаления лидов чата и его предпросмотра (план §3.3): либо `ids`,
 * либо `filter: { handled? }` (+ `expectedTotal` у операции). `filter: {}`
 * значит все лиды списка; анонимные разговоры не затрагиваются никогда.
 */
export class ChatBulkDto {
  @Allow()
  ids?: unknown;

  @Allow()
  filter?: unknown;

  @Allow()
  expectedTotal?: unknown;
}

export interface ChatLeadsFilter {
  handled?: boolean;
}

export function parseChatSelection(
  dto: ChatBulkDto,
  purpose: 'DELETE' | 'PREVIEW',
): ParsedSelection<ChatLeadsFilter> {
  return parseBulkSelection(dto, {
    requireExpectedTotal: purpose === 'DELETE',
    parseFilter: parseFilter,
  });
}

function parseFilter(raw: unknown, details: ApiErrorDetail[]): ChatLeadsFilter | null {
  const object = readFilterObject(raw, ['handled'], details);
  if (!object) return null;
  const handled = object.handled;
  if (handled !== undefined && handled !== null && typeof handled !== 'boolean') {
    details.push({ field: 'filter.handled', code: 'INVALID' });
    return null;
  }
  return typeof handled === 'boolean' ? { handled } : {};
}
