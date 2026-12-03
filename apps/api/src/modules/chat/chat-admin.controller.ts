import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@common/decorators/current-user.decorator';
import { RequirePermissions } from '@common/decorators/require-permissions.decorator';
import { toActor, type AuthUser } from '@common/types/auth-user';
import { ChatService } from './chat.service';
import { ChatBulkDto, parseChatSelection } from './dto/bulk-delete.dto';
import { LeadQueryDto } from './dto/lead-query.dto';
import type { BulkReport } from '@common/bulk/bulk';
import type { ChatConversation, ChatLeadList, ChatLeadRow, ChatLeadsPreview } from './public';

/** Размер страницы списка лидов по умолчанию — как в остальных списках админки. */
const DEFAULT_PER_PAGE = 20;

/**
 * Лиды из чата в админке (docs/CHAT.md §5.2).
 *
 * Контроллер живёт в модуле `chat`, а не в `admin`, хотя маршруты начинаются
 * на `/admin`: таблицами владеет chat, и список лидов — это его собственный
 * запрос к своим таблицам. В `admin` он потребовал бы публичного сервиса
 * ради трёх эндпоинтов и лишнего слоя пересылки.
 */
@RequirePermissions('admin.access')
@Controller('admin/chat')
export class ChatAdminController {
  constructor(private readonly chat: ChatService) {}

  @RequirePermissions('chat.leads.read')
  @Get('sessions')
  async leads(@Query() query: LeadQueryDto): Promise<ChatLeadList> {
    return this.chat.listLeads({
      // Пустая строка — фильтр снят, а не «только новые».
      ...(query.handled === undefined || query.handled === ''
        ? {}
        : { handled: query.handled === 'true' }),
      page: query.page ?? 1,
      perPage: query.perPage ?? DEFAULT_PER_PAGE,
    });
  }

  @RequirePermissions('chat.leads.read')
  @Get('sessions/:id')
  async conversation(@Param('id', ParseUUIDPipe) id: string): Promise<ChatConversation> {
    return this.chat.getConversation(id);
  }

  @RequirePermissions('chat.leads.handle')
  @Post('sessions/:id/handled')
  @HttpCode(200)
  async markHandled(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ChatLeadRow> {
    return this.chat.markHandled(id, { id: user.id });
  }

  /**
   * Удаление лидов (план §3.3). Отдельного эндпоинта для одного разговора
   * нет: страница разговора шлёт { ids: [id] }. Права проверяет guard до
   * разбора тела.
   */
  @RequirePermissions('chat.leads.delete')
  @Post('sessions/bulk/delete')
  @HttpCode(200)
  async bulkDelete(@Body() dto: ChatBulkDto, @CurrentUser() user: AuthUser): Promise<BulkReport> {
    const selection = parseChatSelection(dto, 'DELETE');
    return this.chat.deleteLeads(
      selection.kind === 'ids'
        ? { ids: selection.ids }
        : { filter: selection.filter, expectedTotal: selection.expectedTotal ?? 0 },
      toActor(user),
    );
  }

  /** Состав выбора лидов для диалога. Ничего не меняет. */
  @RequirePermissions('chat.leads.delete')
  @Post('sessions/bulk/preview')
  @HttpCode(200)
  async bulkPreview(@Body() dto: ChatBulkDto): Promise<ChatLeadsPreview> {
    const selection = parseChatSelection(dto, 'PREVIEW');
    return this.chat.previewLeads(
      selection.kind === 'ids' ? { ids: selection.ids } : { filter: selection.filter },
    );
  }
}
