import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { hasPermission } from '@common/auth/permissions';
import type { BulkAction, BulkReport, ParsedSelection } from '@common/bulk/bulk';
import { AppException } from '@common/errors/app.exception';
import { ErrorCode } from '@common/errors/error-codes';
import type { Actor } from '@common/types/auth-user';
import { RequestStatus } from '@db/enums';
import { AUTH_PUBLIC_SERVICE, type AuthPublicService, type PublicUser } from '@modules/auth/public';
import { FILES_PUBLIC_SERVICE, type FilesPublicService } from '@modules/files/public';
import { PRICING_PUBLIC_SERVICE, type PricingPublicService } from '@modules/pricing/public';
import {
  REQUESTS_PUBLIC_SERVICE,
  type RequestsFilter,
  type RequestsPreview,
  type RequestsPublicService,
  type RequestView,
} from '@modules/requests/public';
import type { RequestsBulkFilter } from './dto/bulk-selection.dto';

/** PDF-смета: единственный допустимый формат (US-5). */
const QUOTE_MIME = 'application/pdf';
const MAX_QUOTE_SIZE = 25 * 1024 * 1024;

export interface AdminQueueItem {
  id: string;
  number: number;
  status: RequestStatus;
  needsManual: boolean;
  createdAt: string;
  client: Pick<PublicUser, 'id' | 'fullName' | 'email' | 'phone' | 'address'> | null;
  estimateSummary: { amountMin: number; amountMax: number } | null;
  filesCount: number;
  duplicatePhoneCount: number;
  /** Дата архивации; null у активной заявки. */
  archivedAt: string | null;
  /** Кто заархивировал; null у активной или если учётной записи больше нет. */
  archivedBy: { id: string; fullName: string } | null;
}

export interface AdminQueueResponse {
  items: AdminQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  /** Размер вкладок целиком, без статуса и телефона. archive = null без права видеть архив. */
  counts: { active: number; archive: number | null };
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @Inject(REQUESTS_PUBLIC_SERVICE) private readonly requests: RequestsPublicService,
    @Inject(AUTH_PUBLIC_SERVICE) private readonly auth: AuthPublicService,
    @Inject(FILES_PUBLIC_SERVICE) private readonly files: FilesPublicService,
    @Inject(PRICING_PUBLIC_SERVICE) private readonly pricing: PricingPublicService,
  ) {}

  /**
   * Очередь сметчика: вкладка, фильтр по статусу, сортировка по дате,
   * поиск дублей по телефону. Вкладка «Архив» только с правом
   * requests.archive.view, иначе 403.
   */
  async listQueue(params: {
    archived: boolean;
    status?: RequestStatus;
    phone?: string;
    page: number;
    pageSize: number;
    sortDirection: 'asc' | 'desc';
    actor: Actor;
  }): Promise<AdminQueueResponse> {
    this.assertCanSeeTab(params.archived, params.actor);
    const seesArchive = hasPermission(params.actor, 'requests.archive.view');
    const tabs = await this.requests.countTabs();
    const counts = { active: tabs.active, archive: seesArchive ? tabs.archived : null };

    const filter = await this.toRequestsFilter({
      archived: params.archived,
      ...(params.status ? { status: params.status } : {}),
      ...(params.phone ? { phone: params.phone } : {}),
    });
    const { items, total } = await this.requests.listForStaff({
      filter,
      page: params.page,
      pageSize: params.pageSize,
      sortDirection: params.sortDirection,
    });

    const userIds = new Set(items.map((item) => item.userId));
    for (const item of items) if (item.archivedById) userIds.add(item.archivedById);
    const users = await this.auth.getUsersByIds([...userIds]);
    const byId = new Map(users.map((user) => [user.id, user]));
    const clients = [...new Set(items.map((item) => item.userId))]
      .map((id) => byId.get(id))
      .filter((user): user is PublicUser => user !== undefined);
    const duplicates = await this.countDuplicatesByPhone(clients);

    return {
      items: items.map((request) => {
        const client = byId.get(request.userId) ?? null;
        const archivedBy = request.archivedById ? byId.get(request.archivedById) : undefined;
        return {
          id: request.id,
          number: request.number,
          status: request.status,
          needsManual: request.needsManual,
          createdAt: request.createdAt,
          client: client
            ? {
                id: client.id,
                fullName: client.fullName,
                email: client.email,
                phone: client.phone,
                address: client.address,
              }
            : null,
          estimateSummary:
            request.estimate &&
            request.estimate.amountMin !== null &&
            request.estimate.amountMax !== null
              ? { amountMin: request.estimate.amountMin, amountMax: request.estimate.amountMax }
              : null,
          filesCount: request.files.length,
          duplicatePhoneCount: client ? (duplicates.get(client.phone) ?? 1) : 0,
          archivedAt: request.archivedAt,
          archivedBy: archivedBy ? { id: archivedBy.id, fullName: archivedBy.fullName } : null,
        };
      }),
      total,
      page: params.page,
      pageSize: params.pageSize,
      counts,
    };
  }

  /**
   * Карточка заявки: параметры, контакты, файлы, смета и журнал на одном экране.
   * Смета и журнал приходят из самой заявки — тот же ответ видит и клиент
   * в кабинете, админка добавляет к нему контакты, признак архива и ФИО
   * авторов переходов. Архивная без права видеть архив: 404.
   */
  async getRequestCard(requestId: string, actor: Actor) {
    const request = await this.requests.getDetailForStaff(requestId, actor);
    if (!request) throw new AppException(404, ErrorCode.NOT_FOUND, 'Request not found');

    const { archivedById, ...card } = request;
    const [client, archivedBy] = await Promise.all([
      this.auth.getUserById(request.userId),
      archivedById ? this.auth.getUserById(archivedById) : Promise.resolve(null),
    ]);
    return {
      ...card,
      client,
      archivedBy: archivedBy ? { id: archivedBy.id, fullName: archivedBy.fullName } : null,
    };
  }

  async changeStatus(params: {
    requestId: string;
    to: RequestStatus;
    actor: Actor;
    comment?: string;
  }): Promise<RequestView> {
    return this.requests.transitionStatus({
      requestId: params.requestId,
      to: params.to,
      actor: params.actor,
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
    });
  }

  /**
   * Массовая операция над заявками. Admin только переводит телефон в
   * пользователей и проверяет вкладку; оркеструет владелец агрегата.
   */
  async bulk(
    action: BulkAction,
    selection: ParsedSelection<RequestsBulkFilter>,
    actor: Actor,
  ): Promise<BulkReport> {
    if (selection.kind === 'ids') return this.requests.bulk(action, { ids: selection.ids }, actor);
    this.assertCanSeeTab(selection.filter.archived, actor);
    const filter = await this.toRequestsFilter(selection.filter);
    return this.requests.bulk(
      action,
      // expectedTotal обязателен у операции: разбор тела это уже проверил.
      { filter, expectedTotal: selection.expectedTotal ?? 0 },
      actor,
    );
  }

  async preview(
    selection: ParsedSelection<RequestsBulkFilter>,
    actor: Actor,
  ): Promise<RequestsPreview> {
    if (selection.kind === 'ids') return this.requests.preview({ ids: selection.ids });
    this.assertCanSeeTab(selection.filter.archived, actor);
    return this.requests.preview({ filter: await this.toRequestsFilter(selection.filter) });
  }

  private assertCanSeeTab(archived: boolean, actor: Actor): void {
    if (archived && !hasPermission(actor, 'requests.archive.view')) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Archive is not available');
    }
  }

  /** Телефон в фильтре значит «заявки клиентов с этим номером». */
  private async toRequestsFilter(filter: RequestsBulkFilter): Promise<RequestsFilter> {
    return {
      archived: filter.archived,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.phone ? { userIds: await this.auth.findUserIdsByPhone(filter.phone) } : {}),
    };
  }

  /**
   * Загрузка сметы. Файл кладётся в хранилище через модуль files,
   * затем заявка переводится в QUOTE_READY — клиент получает письмо.
   */
  async uploadQuote(params: {
    requestId: string;
    actor: Actor;
    totalAmount: number;
    file: { buffer: Buffer; mimetype: string; size: number };
  }) {
    const request = await this.requests.getForStaff(params.requestId, params.actor);
    if (!request) throw new AppException(404, ErrorCode.NOT_FOUND, 'Request not found');

    if (params.file.mimetype !== QUOTE_MIME) {
      throw new AppException(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Quote must be a PDF file');
    }
    if (params.file.size > MAX_QUOTE_SIZE) {
      throw new AppException(413, ErrorCode.FILE_TOO_LARGE, 'Quote file exceeds 25 MB limit');
    }
    if (!Number.isInteger(params.totalAmount) || params.totalAmount <= 0) {
      throw new AppException(
        422,
        ErrorCode.VALIDATION_FAILED,
        'totalAmount must be a positive integer',
        {
          details: [{ field: 'totalAmount', code: 'INVALID' }],
        },
      );
    }

    // Ключ объекта не завязан на идентификатор сметы: строку заводит владелец
    // агрегата (модуль requests), а в хранилище файл кладётся раньше неё.
    const fileKey = `quotes/${params.requestId}/${randomUUID()}.pdf`;
    await this.files.putObject(fileKey, params.file.buffer, QUOTE_MIME);

    const quote = await this.requests.registerQuote({
      requestId: params.requestId,
      authorId: params.actor.id,
      fileKey,
      totalAmount: params.totalAmount,
    });

    if (request.status !== RequestStatus.QUOTE_READY) {
      await this.requests.transitionStatus({
        requestId: params.requestId,
        to: RequestStatus.QUOTE_READY,
        actor: params.actor,
      });
    }

    // Отклонение автооценки от финальной сметы — метрика качества коэффициентов.
    const base = request.estimate?.amountBase ?? null;
    const deviation = base ? ((params.totalAmount - base) / base) * 100 : null;
    this.logger.log(
      `event=quote_uploaded request=${params.requestId} total=${params.totalAmount} deviationPct=${
        deviation === null ? '-' : deviation.toFixed(1)
      }`,
    );

    return { ...quote, isCurrent: true };
  }

  /**
   * Ссылка на скачивание сметы: с правом quotes.download — любую видимую,
   * без него только свою. Архивная без права видеть архив: 404.
   */
  async getQuoteDownloadUrl(requestId: string, actor: Actor) {
    if (!hasPermission(actor, 'quotes.download')) {
      if (!(await this.requests.isOwnedBy(requestId, actor.id))) {
        throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
      }
    } else if (!(await this.requests.getForStaff(requestId, actor))) {
      throw new AppException(404, ErrorCode.NOT_FOUND, 'Request not found');
    }
    const quote = await this.requests.getCurrentQuote(requestId);
    if (!quote) throw new AppException(404, ErrorCode.NOT_FOUND, 'Quote not found');
    return this.files.createDownloadUrlForKey(quote.fileKey);
  }

  async createRateVersion(rates: Record<string, number>, actorId: string, note?: string) {
    return this.pricing.createRateVersion(rates, actorId, note);
  }

  async listUsers(page: number, pageSize: number) {
    return this.auth.listUsers(page, pageSize);
  }

  async listRateVersions() {
    return { items: await this.pricing.listRateVersions() };
  }

  private async countDuplicatesByPhone(clients: PublicUser[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    for (const phone of new Set(clients.map((client) => client.phone))) {
      result.set(phone, (await this.auth.findUserIdsByPhone(phone)).length);
    }
    return result;
  }
}
