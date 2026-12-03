import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '@common/decorators/current-user.decorator';
import { RequirePermissions } from '@common/decorators/require-permissions.decorator';
import { AppException } from '@common/errors/app.exception';
import { ErrorCode } from '@common/errors/error-codes';
import { toActor, type AuthUser } from '@common/types/auth-user';
import { UpdateRatesDto } from './dto/update-rates.dto';
import { AdminService } from './admin.service';
import { BulkSelectionDto, parseRequestsSelection } from './dto/bulk-selection.dto';
import { ChangeStatusDto } from './dto/change-status.dto';
import { QueueQueryDto } from './dto/queue-query.dto';
import { UploadQuoteDto } from './dto/upload-quote.dto';

/** Загруженный через multipart файл сметы. */
interface UploadedQuoteFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/**
 * Админка: очередь сметчика, сметы, редактор ставок.
 *
 * Каждый эндпоинт закрыт правами, а не списком ролей (docs/ARCHITECTURE.md
 * §6.3): на классе вход в админку, на методе конкретное действие. Какой роли
 * какие права, решает таблица в @common/auth/permissions.
 */
@RequirePermissions('admin.access')
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @RequirePermissions('requests.read_all')
  @Get('requests')
  async queue(@Query() query: QueueQueryDto, @CurrentUser() user: AuthUser) {
    return this.admin.listQueue({
      archived: query.archived === 'true',
      actor: toActor(user),
      ...(query.status ? { status: query.status } : {}),
      ...(query.phone ? { phone: query.phone } : {}),
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 20,
      sortDirection: query.sort === 'createdAt:asc' ? 'asc' : 'desc',
    });
  }

  @RequirePermissions('requests.read_all')
  @Get('requests/:id')
  async card(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.admin.getRequestCard(id, toActor(user));
  }

  // --- массовые операции (план §3.3) ---------------------------------------
  //
  // Отдельных эндпоинтов для одной заявки нет: карточка шлёт { ids: [id] }.
  // Права проверяет guard до разбора тела: без права ответ 403 при любом теле.

  @RequirePermissions('requests.archive')
  @Post('requests/bulk/archive')
  @HttpCode(200)
  async bulkArchive(@Body() dto: BulkSelectionDto, @CurrentUser() user: AuthUser) {
    return this.admin.bulk('ARCHIVE', parseRequestsSelection(dto, 'ARCHIVE'), toActor(user));
  }

  @RequirePermissions('requests.restore')
  @Post('requests/bulk/restore')
  @HttpCode(200)
  async bulkRestore(@Body() dto: BulkSelectionDto, @CurrentUser() user: AuthUser) {
    return this.admin.bulk('RESTORE', parseRequestsSelection(dto, 'RESTORE'), toActor(user));
  }

  @RequirePermissions('requests.delete')
  @Post('requests/bulk/delete')
  @HttpCode(200)
  async bulkDelete(@Body() dto: BulkSelectionDto, @CurrentUser() user: AuthUser) {
    return this.admin.bulk('DELETE', parseRequestsSelection(dto, 'DELETE'), toActor(user));
  }

  /** Состав выбора для диалога подтверждения. Ничего не меняет. */
  @RequirePermissions('requests.archive.view')
  @Post('requests/bulk/preview')
  @HttpCode(200)
  async bulkPreview(@Body() dto: BulkSelectionDto, @CurrentUser() user: AuthUser) {
    return this.admin.preview(parseRequestsSelection(dto, 'PREVIEW'), toActor(user));
  }

  @RequirePermissions('requests.status.change')
  @Patch('requests/:id/status')
  @HttpCode(200)
  async changeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.admin.changeStatus({
      requestId: id,
      to: dto.to,
      actor: toActor(user),
      ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
    });
  }

  @RequirePermissions('quotes.upload')
  @Post('requests/:id/quote')
  @HttpCode(201)
  @UseInterceptors(FileInterceptor('file'))
  async uploadQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadQuoteDto,
    @UploadedFile() file: UploadedQuoteFile | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    if (!file) {
      throw new AppException(422, ErrorCode.VALIDATION_FAILED, 'Quote file is required', {
        details: [{ field: 'file', code: 'REQUIRED' }],
      });
    }
    return this.admin.uploadQuote({
      requestId: id,
      actor: toActor(user),
      totalAmount: dto.totalAmount,
      file,
    });
  }

  @RequirePermissions('quotes.download')
  @Get('requests/:id/quote/download-url')
  async quoteDownloadUrl(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.admin.getQuoteDownloadUrl(id, toActor(user));
  }

  @RequirePermissions('pricing.rates.read')
  @Get('pricing/rates/versions')
  async rateVersions() {
    return this.admin.listRateVersions();
  }

  @RequirePermissions('users.read')
  @Get('users')
  async users(@Query() query: QueueQueryDto) {
    return this.admin.listUsers(query.page ?? 1, query.pageSize ?? 20);
  }

  @RequirePermissions('pricing.rates.write')
  @Put('pricing/rates')
  @HttpCode(201)
  async updateRates(@Body() dto: UpdateRatesDto, @CurrentUser() user: AuthUser) {
    return this.admin.createRateVersion(dto.rates, user.id, dto.note);
  }
}
