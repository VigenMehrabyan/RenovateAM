import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CONFIG, type AppConfig } from '@config';
import { hasPermission } from '@common/auth/permissions';
import {
  assertSelectionMatches,
  buildReport,
  BULK_MAX_BY_FILTER,
  type BulkAction,
  type BulkReport,
  type BulkReportItem,
} from '@common/bulk/bulk';
import { AppException } from '@common/errors/app.exception';
import { ErrorCode } from '@common/errors/error-codes';
import { isForeignKeyViolation, isUniqueViolation } from '@common/prisma/prisma-errors';
import type { Actor } from '@common/types/auth-user';
import { DecisionResult, Locale, RejectionReason, RequestStatus, UserRole } from '@db/enums';
import type { Comment, Decision, Quote } from '@db';
import { AUDIT_PUBLIC_SERVICE, type AuditPublicService } from '@modules/audit/public';
import { AUTH_PUBLIC_SERVICE, type AuthPublicService } from '@modules/auth/public';
import {
  FILES_PUBLIC_SERVICE,
  type FileMeta,
  type FilesPublicService,
} from '@modules/files/public';
import {
  NOTIFICATIONS_PUBLIC_SERVICE,
  type NotificationsPublicService,
} from '@modules/notifications/public';
import { PRICING_PUBLIC_SERVICE, type PricingPublicService } from '@modules/pricing/public';
import type { CreateCommentDto } from './dto/create-comment.dto';
import type { CreateRequestDto } from './dto/create-request.dto';
import type { DecisionDto } from './dto/decision.dto';
import {
  RequestsRepository,
  scopeWhere,
  type ArchiveOutcome,
  type DeletedRequestSnapshot,
  type RequestWithDecision,
} from './requests.repository';
import {
  CLIENT_ATTENTION_STATUSES,
  checkTransition,
  isManualTransition,
  TERMINAL_STATUSES,
  type TransitionActor,
} from './status-machine';
import type {
  CommentView,
  RequestDetailView,
  RequestFileView,
  RequestQuoteView,
  RequestQuoteWithKey,
  RequestsFilter,
  RequestsPreview,
  RequestsPublicService,
  RequestsSelection,
  RequestView,
  StaffRequestDetailView,
  StaffRequestView,
  StatusLogView,
  TransitionCommand,
} from './public';

/**
 * Антидубль вместо снятого инварианта «одна активная заявка».
 *
 * Заявок у клиента может быть сколько угодно одновременно, но три штуки за час
 * — это уже не «второй объект», а промах по кнопке или перезагрузка страницы
 * с повторной отправкой. Порог выбран выше правдоподобного ручного сценария
 * (посчитал и отправил два-три объекта подряд) и ниже любого случайного
 * дребезга.
 */
export const MAX_REQUESTS_PER_WINDOW = 3;

/** Длина окна антидубля — один час. */
export const REQUEST_WINDOW_MS = 60 * 60 * 1000;

/** Сколько заявок со сметой или решением перечисляет предпросмотр. */
export const PREVIEW_FLAGGED_LIMIT = 10;

/** Что нужно знать о заявке, чтобы решить, видит ли её актор. */
interface Visibility {
  userId: string;
  archivedAt: Date | null;
}

@Injectable()
export class RequestsService implements RequestsPublicService {
  private readonly logger = new Logger(RequestsService.name);

  constructor(
    private readonly repository: RequestsRepository,
    @Inject(PRICING_PUBLIC_SERVICE) private readonly pricing: PricingPublicService,
    @Inject(FILES_PUBLIC_SERVICE) private readonly files: FilesPublicService,
    @Inject(AUTH_PUBLIC_SERVICE) private readonly auth: AuthPublicService,
    @Inject(NOTIFICATIONS_PUBLIC_SERVICE)
    private readonly notifications: NotificationsPublicService,
    @Inject(AUDIT_PUBLIC_SERVICE) private readonly audit: AuditPublicService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // --- создание ------------------------------------------------------------

  async create(userId: string, dto: CreateRequestDto): Promise<RequestView> {
    let needsManual = true;
    let quickEstimateId: string | null = null;

    if (dto.quickEstimateId) {
      const estimate = await this.pricing.getQuickEstimate(dto.quickEstimateId, userId);
      if (!estimate) {
        throw new AppException(404, ErrorCode.NOT_FOUND, 'Quick estimate not found');
      }
      // Расчёт действует 30 дней; протухший требует пересчёта (MVP §7).
      if (new Date(estimate.expiresAt).getTime() < Date.now()) {
        throw new AppException(410, ErrorCode.ESTIMATE_EXPIRED, 'Quick estimate expired');
      }
      needsManual = estimate.needsManualReview;
      quickEstimateId = estimate.id;
    }

    const created = await this.repository.createWithLogWithinLimit(
      {
        userId,
        quickEstimateId,
        status: RequestStatus.NEW,
        address: dto.address.trim(),
        needsManual,
        comment: dto.comment ?? null,
      },
      {
        maxPerWindow: MAX_REQUESTS_PER_WINDOW,
        windowStart: new Date(Date.now() - REQUEST_WINDOW_MS),
      },
    );

    if (!created) {
      throw new AppException(
        429,
        ErrorCode.REQUEST_LIMIT_REACHED,
        `No more than ${MAX_REQUESTS_PER_WINDOW} requests per hour`,
      );
    }

    if (dto.fileIds && dto.fileIds.length > 0) {
      await this.files.attachToRequest(dto.fileIds, created.id, userId);
    }

    const user = await this.auth.getUserById(userId);
    if (user) {
      await this.notifications.send({
        type: 'REQUEST_SUBMITTED',
        to: user.email,
        locale: user.locale,
        requestNumber: created.number,
      });
    }

    this.logger.log(
      `event=request_submitted request=${created.id} needsManual=${needsManual} files=${dto.fileIds?.length ?? 0}`,
    );
    return this.toView(created);
  }

  // --- чтение --------------------------------------------------------------

  async getForStaff(requestId: string, actor: Actor): Promise<StaffRequestView | null> {
    const request = await this.repository.findById(requestId);
    if (!request || !this.isVisible(request, actor)) return null;
    return { ...(await this.toView(request)), ...archiveFields(request) };
  }

  async getDetailForStaff(requestId: string, actor: Actor): Promise<StaffRequestDetailView | null> {
    const request = await this.repository.findById(requestId);
    if (!request || !this.isVisible(request, actor)) return null;
    return {
      ...(await this.toDetailView(request, { withActorNames: true })),
      ...archiveFields(request),
    };
  }

  /**
   * Чтение с проверкой доступа: свои заявки — владельцу, любые — с правом
   * requests.read_all. Архивная заявка без права requests.archive.view для
   * сотрудника не существует (404), владелец видит свою как раньше.
   */
  async getForActor(requestId: string, actor: Actor): Promise<RequestDetailView> {
    const request = await this.repository.findById(requestId);
    if (!request) throw notFound();
    if (!this.canRead(request, actor)) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
    }
    if (!this.isVisible(request, actor)) throw notFound();
    return this.toDetailView(request, {
      withActorNames: hasPermission(actor, 'requests.read_all'),
    });
  }

  /**
   * Список заявок клиента. Сначала те, где ход за клиентом (смета готова,
   * нужны данные), дальше — по дате последнего изменения: кабинет открывают,
   * чтобы увидеть, что требуется сделать.
   *
   * Архивные заявки здесь есть и выглядят как раньше: архив это уборка
   * очереди сотрудника, клиент его не видит (решение заказчика 7а.2).
   */
  async listOwn(userId: string): Promise<RequestView[]> {
    const requests = await this.repository.listByUser(userId);
    const ordered = [
      ...requests.filter((request) => CLIENT_ATTENTION_STATUSES.includes(request.status)),
      ...requests.filter((request) => !CLIENT_ATTENTION_STATUSES.includes(request.status)),
    ];
    return this.toViews(ordered);
  }

  async isOwnedBy(requestId: string, userId: string): Promise<boolean> {
    const request = await this.repository.findById(requestId);
    return request !== null && request.userId === userId;
  }

  async listForStaff(params: {
    filter: RequestsFilter;
    page: number;
    pageSize: number;
    sortDirection: 'asc' | 'desc';
  }): Promise<{ items: StaffRequestView[]; total: number }> {
    const { items, total } = await this.repository.list({
      scope: params.filter,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      sortDirection: params.sortDirection,
    });
    const views = await this.toViews(items);
    return {
      items: views.map((view, index) => ({ ...view, ...archiveFields(items[index]!) })),
      total,
    };
  }

  async countTabs(): Promise<{ active: number; archived: number }> {
    return this.repository.countTabs();
  }

  /**
   * Журнал смены статусов. ФИО автора только сотруднику: клиенту автор
   * перехода не показывается (К-П3.8).
   */
  private async getStatusLog(
    requestId: string,
    options: { withActorNames: boolean },
  ): Promise<StatusLogView[]> {
    const entries = await this.repository.listStatusLog(requestId);
    const actors = new Map<string, { name: string; deleted: boolean }>();
    if (options.withActorNames) {
      const actorIds = [
        ...new Set(entries.map((entry) => entry.actorId).filter((id): id is string => !!id)),
      ];
      for (const user of await this.auth.getUsersByIds(actorIds)) {
        actors.set(user.id, { name: user.fullName, deleted: user.deleted });
      }
    }
    return entries.map((entry) => ({
      id: entry.id,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      actorId: entry.actorId,
      actorName: entry.actorId ? (actors.get(entry.actorId)?.name ?? null) : null,
      // Сотрудник удалён мягко: имя на месте, сайт пишет «(удалён)» (К-Е.5).
      // Клиенту автор не показывается вовсе, поэтому всегда false.
      actorDeleted: entry.actorId ? (actors.get(entry.actorId)?.deleted ?? false) : false,
      manual: entry.isManual,
      comment: entry.comment,
      createdAt: entry.createdAt.toISOString(),
    }));
  }

  // --- обсуждение ----------------------------------------------------------

  /**
   * Новое сообщение в обсуждении заявки.
   *
   * Обсуждение существует ради одного: чтобы сметчик спросил, а клиент дослал
   * недостающее, не поднимая трубку. Поэтому писать может и клиент в своей
   * заявке, и сотрудник в любой, а право проверяется здесь, на каждом запросе,
   * а не скрытием кнопки в интерфейсе.
   *
   * Правки и удаления нет: переписка о деньгах — документ. Опечатка
   * исправляется следующим сообщением.
   */
  async addComment(requestId: string, actor: Actor, dto: CreateCommentDto): Promise<CommentView> {
    const request = await this.repository.findById(requestId);
    if (!request) throw notFound();
    const isOwner = request.userId === actor.id;
    if (!isOwner && !hasPermission(actor, 'requests.comment')) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
    }
    if (!this.isVisible(request, actor)) throw notFound();
    // Лента отклонённой заявки остаётся читаемой, но дописывать в неё нечего:
    // решение необратимо, обсуждать больше нечего.
    if (request.status === RequestStatus.REJECTED) {
      throw new AppException(
        409,
        ErrorCode.DISCUSSION_CLOSED,
        'Discussion is read-only for a rejected request',
      );
    }

    const text = dto.text.trim();
    const fileIds = dto.fileIds ?? [];
    if (text.length === 0 && fileIds.length === 0) {
      throw new AppException(422, ErrorCode.VALIDATION_FAILED, 'Message must carry text or files', {
        details: [{ field: 'text', code: 'REQUIRED' }],
      });
    }

    // Вложения привязываются к заявке ДО создания сообщения: файл, о котором
    // сообщение говорит, обязан уже лежать в заявке, а не появиться позже.
    const attachedIds = await this.attachCommentFiles(fileIds, request.id, actor.id);

    let created: { comment: Comment; restored: boolean };
    try {
      created = await this.repository.createComment({
        requestId: request.id,
        authorId: actor.id,
        // Роль пишется в саму запись: учётную запись могут отключить или
        // перевести, а лента обязана остаться читаемой.
        authorRole: actor.role,
        text,
        fileIds: attachedIds,
        // Пишет владелец: архивная заявка возвращается в «Активные» (К-П2.21).
        // Сотрудник, пишущий в архивную, архив не снимает (К-П2.9).
        restoreFromArchive: isOwner,
      });
    } catch (error) {
      // Заявку удалили между проверкой и записью: её больше нет, а не сбой.
      if (isForeignKeyViolation(error)) throw notFound();
      throw error;
    }
    const { comment, restored } = created;
    if (restored) await this.recordClientRestore(request, actor, 'CLIENT_MESSAGE');

    const author = await this.auth.getUserById(actor.id);
    await this.notifyComment(request, comment, author?.email ?? null);
    this.logger.log(
      `event=request_comment_added request=${request.id} role=${actor.role} files=${attachedIds.length}`,
    );

    const files = (await this.files.listByRequest(request.id)).filter((file) =>
      attachedIds.includes(file.id),
    );
    return {
      id: comment.id,
      author: { id: actor.id, name: author?.fullName ?? null, role: comment.authorRole },
      text: comment.text,
      createdAt: comment.createdAt.toISOString(),
      files,
    };
  }

  /**
   * Привязка вложений к заявке через модуль files: второго пути загрузки нет,
   * работает та же двухфазная схема с подписанными ссылками.
   *
   * Возвращает только те файлы, которые действительно оказались в заявке:
   * чужие и неподтверждённые модуль files молча отсеивает.
   */
  private async attachCommentFiles(
    fileIds: string[],
    requestId: string,
    userId: string,
  ): Promise<string[]> {
    if (fileIds.length === 0) return [];
    const files = await this.files.attachToRequest(fileIds, requestId, userId);
    return files.filter((file) => fileIds.includes(file.id)).map((file) => file.id);
  }

  /**
   * Письмо на каждое новое сообщение — требование заказчика. Исключение
   * ровно одно: автору его собственного сообщения письма не уходит.
   *
   * Написал сотрудник — пишем клиенту; написал клиент — на общий ящик
   * `MANAGER_EMAIL` (роли «менеджер» в системе нет, ARCHITECTURE §11, вопрос 7).
   */
  private async notifyComment(
    request: RequestWithDecision,
    comment: Comment,
    authorEmail: string | null,
  ): Promise<void> {
    // Сторона переписки, а не право: писал не клиент, значит, отвечала компания.
    const byStaff = comment.authorRole !== UserRole.CLIENT;
    const owner = await this.auth.getUserById(request.userId);
    const to = byStaff ? (owner?.email ?? null) : this.config.mail.managerEmail || null;
    if (!to) {
      this.logger.warn(`сообщение по заявке ${request.id}: некому отправить письмо`);
      return;
    }
    if (authorEmail && to.toLowerCase() === authorEmail.toLowerCase()) return;

    await this.notifications.send({
      type: 'REQUEST_COMMENT',
      to,
      // У общего ящика профиля нет — язык компании по умолчанию.
      locale: byStaff ? (owner?.locale ?? Locale.RU) : Locale.RU,
      requestNumber: request.number,
      byStaff,
      comment: comment.text,
    });
  }

  /**
   * Лента заявки. Метаданные вложений берутся из уже собранного списка файлов.
   *
   * Клиенту различие ролей компании не нужно: сообщения владельца
   * (SUPER_ADMIN) он видит как от администратора (К-З.8). В базе остаётся
   * фактическая роль, сотрудники видят её как есть.
   */
  private async buildComments(
    requestId: string,
    files: RequestFileView[],
    options: { forStaff: boolean },
  ): Promise<CommentView[]> {
    const [rows, links] = await Promise.all([
      this.repository.listComments(requestId),
      this.repository.listCommentFileLinks([requestId]),
    ]);
    if (rows.length === 0) return [];

    const authorIds = [
      ...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null)),
    ];
    const authors = new Map(
      (await this.auth.getUsersByIds(authorIds)).map((user) => [user.id, user]),
    );
    const metaByFileId = new Map(files.map((file) => [file.id, file]));
    const filesByComment = new Map<string, FileMeta[]>();
    for (const link of links) {
      const meta = metaByFileId.get(link.fileId);
      if (!meta) continue;
      const bucket = filesByComment.get(link.commentId) ?? [];
      bucket.push(meta);
      filesByComment.set(link.commentId, bucket);
    }

    return rows.map((row) => ({
      id: row.id,
      author: {
        id: row.authorId,
        name: row.authorId ? (authors.get(row.authorId)?.fullName ?? null) : null,
        // Роль — из самой записи, а не из профиля: она могла смениться.
        role: options.forStaff ? row.authorRole : roleForClient(row.authorRole),
      },
      text: row.text,
      createdAt: row.createdAt.toISOString(),
      files: filesByComment.get(row.id) ?? [],
    }));
  }

  // --- смета ---------------------------------------------------------------

  async registerQuote(params: {
    requestId: string;
    authorId: string;
    fileKey: string;
    totalAmount: number;
  }): Promise<RequestQuoteView> {
    let quote: Quote;
    try {
      quote = await this.repository.createQuote({
        requestId: params.requestId,
        authorId: params.authorId,
        fileKey: params.fileKey,
        totalAmount: params.totalAmount,
      });
    } catch (error) {
      // Заявку удалили, пока смета летела в хранилище.
      if (isForeignKeyViolation(error)) throw notFound();
      throw error;
    }
    return toQuoteView(quote);
  }

  async getCurrentQuote(requestId: string): Promise<RequestQuoteWithKey | null> {
    const quote = await this.repository.findCurrentQuote(requestId);
    return quote ? { ...toQuoteView(quote), fileKey: quote.fileKey } : null;
  }

  /**
   * Подписанная ссылка на смету для владельца заявки.
   *
   * Клиенту нужен собственный маршрут: `/admin/...` закрыт ролевым гвардом,
   * а `/files/:id/download-url` знает только о файлах клиента — смета лежит
   * в таблице quotes, и по её идентификатору тот эндпоинт отвечал 404.
   */
  async getQuoteDownloadUrl(
    requestId: string,
    actor: Actor,
  ): Promise<{ url: string; expiresAt: string }> {
    const request = await this.repository.findById(requestId);
    if (!request) throw notFound();
    if (request.userId !== actor.id && !hasPermission(actor, 'quotes.download')) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
    }
    if (!this.isVisible(request, actor)) throw notFound();
    const quote = await this.repository.findCurrentQuote(requestId);
    if (!quote) throw new AppException(404, ErrorCode.NOT_FOUND, 'Quote not found');
    return this.files.createDownloadUrlForKey(quote.fileKey);
  }

  // --- переходы ------------------------------------------------------------

  /**
   * Единственная точка смены статуса. Смена статуса и запись в журнал
   * идут одной транзакцией, уведомление уходит ПОСЛЕ её коммита.
   *
   * Режим определяется правами актора: requests.status.change_any даёт
   * любой статус из любого (ADMIN_ANY), requests.status.change ходит по
   * графу (STAFF), без прав остаётся только клиент-владелец.
   */
  async transitionStatus(command: TransitionCommand): Promise<RequestView> {
    const request = await this.repository.findById(command.requestId);
    if (!request) throw notFound();

    const actorKind = transitionActorOf(command.actor);
    if (actorKind === 'CLIENT_OWNER' && request.userId !== command.actor.id) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
    }
    if (!this.isVisible(request, command.actor)) throw notFound();

    const comment = command.comment?.trim() ? command.comment : null;
    const check = checkTransition({
      from: request.status,
      to: command.to,
      actor: actorKind,
      comment,
    });
    if (!check.allowed) {
      if (check.reason === 'COMMENT_REQUIRED') {
        throw new AppException(
          422,
          ErrorCode.COMMENT_REQUIRED,
          `Comment is required for ${request.status} -> ${command.to}`,
        );
      }
      if (check.reason === 'WRONG_ACTOR') {
        throw new AppException(
          403,
          ErrorCode.FORBIDDEN,
          'This transition is not allowed for the actor',
        );
      }
      throw invalidTransition(request.status, command.to);
    }

    // Смету нельзя объявить готовой, пока её нет. Таблицей quotes владеет этот
    // же модуль, поэтому инвариант проверяется здесь, а не со слов вызывающего.
    // Условие данных, а не граф: действует и для администратора (7а.5).
    //
    // Код отдельный: переход IN_PROGRESS → QUOTE_READY разрешён матрицей, не
    // выполнено только условие. Под кодом INVALID_STATUS_TRANSITION сметчик
    // читал «такой переход статуса запрещён» и не понимал, что от него нужно
    // всего-то загрузить смету.
    if (command.to === RequestStatus.QUOTE_READY) {
      const quote = await this.repository.findCurrentQuote(request.id);
      if (!quote) {
        throw new AppException(409, ErrorCode.QUOTE_REQUIRED, 'Request has no current quote');
      }
    }

    const manual = actorKind === 'ADMIN_ANY' && isManualTransition(request.status, command.to);
    const result = await this.repository.transition({
      requestId: request.id,
      from: request.status,
      to: command.to,
      actorId: command.actor.id,
      comment,
      manual,
      // Выход из ACCEPTED/REJECTED снимает решение клиента: иначе кабинет
      // показывает «вы приняли» при другом статусе, и решить заново нельзя.
      dropDecision: TERMINAL_STATUSES.includes(request.status),
    });
    if (!result) {
      // Статус успел смениться параллельно, либо заявку удалили.
      if (!(await this.repository.findById(request.id))) throw notFound();
      throw invalidTransition(request.status, command.to);
    }

    await this.notifyTransition(result.request, command.to, comment);
    this.logger.log(
      `event=request_status_changed request=${request.id} from=${request.status} to=${command.to} actor=${command.actor.role} manual=${manual}`,
    );
    if (manual) {
      await this.audit.record({
        actorId: command.actor.id,
        actorRole: command.actor.role,
        action: 'REQUEST_STATUS_MANUAL',
        targetType: 'REQUEST',
        targetId: request.id,
        targetNumber: request.number,
        operationId: randomUUID(),
        operationSize: 1,
        details: {
          from: request.status,
          to: command.to,
          comment,
          // Текст снятого решения клиента остаётся здесь, а не в журнале
          // статусов: тот видит клиент (решение 7а.4, план Р-5).
          ...(result.removedDecision ? { decision: decisionSnapshot(result.removedDecision) } : {}),
        },
      });
    }
    return this.toView(result.request);
  }

  /** Решение клиента по смете (US-6). */
  async decide(requestId: string, userId: string, dto: DecisionDto): Promise<RequestView> {
    const request = await this.repository.findById(requestId);
    if (!request) throw notFound();
    if (request.userId !== userId) {
      throw new AppException(403, ErrorCode.FORBIDDEN, 'Request belongs to another user');
    }
    if (request.decision || TERMINAL_STATUSES.includes(request.status)) {
      throw decisionAlreadyMade();
    }

    const target =
      dto.result === DecisionResult.ACCEPTED ? RequestStatus.ACCEPTED : RequestStatus.REJECTED;
    const check = checkTransition({ from: request.status, to: target, actor: 'CLIENT_OWNER' });
    if (!check.allowed) throw invalidTransition(request.status, target);

    if (dto.result === DecisionResult.REJECTED) {
      if (!dto.reason) {
        throw new AppException(422, ErrorCode.VALIDATION_FAILED, 'Rejection reason is required', {
          details: [{ field: 'reason', code: 'REQUIRED' }],
        });
      }
      if (dto.reason === RejectionReason.OTHER && !dto.comment?.trim()) {
        throw new AppException(422, ErrorCode.VALIDATION_FAILED, 'Comment is required for OTHER', {
          details: [{ field: 'comment', code: 'REQUIRED' }],
        });
      }
    }

    let result: Awaited<ReturnType<RequestsRepository['createDecision']>>;
    try {
      result = await this.repository.createDecision({
        requestId: request.id,
        from: request.status,
        to: target,
        actorId: userId,
        data: {
          requestId: request.id,
          result: dto.result,
          reason: dto.result === DecisionResult.REJECTED ? (dto.reason ?? null) : null,
          comment: dto.comment ?? null,
        },
      });
    } catch (error) {
      // Два решения одновременно: второе упирается в уникальность.
      if (isUniqueViolation(error)) throw decisionAlreadyMade();
      throw error;
    }
    if (!result) {
      // Статус сменили параллельно (например, администратор): решение не
      // затирает чужой переход.
      const current = await this.repository.findById(request.id);
      if (!current) throw notFound();
      if (current.decision || TERMINAL_STATUSES.includes(current.status)) {
        throw decisionAlreadyMade();
      }
      throw invalidTransition(current.status, target);
    }

    if (result.restored) {
      await this.recordClientRestore(
        request,
        { id: userId, role: UserRole.CLIENT },
        'CLIENT_DECISION',
      );
    }
    await this.notifyDecision(result.request, dto.result);
    this.logger.log(
      `event=decision_made request=${request.id} result=${dto.result} reason=${dto.reason ?? '-'}`,
    );
    return this.toView(result.request);
  }

  // --- архив и удаление ----------------------------------------------------

  async bulk(action: BulkAction, selection: RequestsSelection, actor: Actor): Promise<BulkReport> {
    const ids = await this.resolveSelection(selection);
    const operation = { id: randomUUID(), size: ids.length };

    if (action === 'DELETE') return this.deleteMany(ids, actor, operation);

    const items: BulkReportItem[] = [];
    for (const id of ids) {
      items.push(await this.archiveOrRestoreOne(action, id, actor, operation));
    }
    return buildReport(action, items);
  }

  async preview(
    selection: { ids: string[] } | { filter: RequestsFilter },
  ): Promise<RequestsPreview> {
    const where = 'ids' in selection ? { id: { in: selection.ids } } : scopeWhere(selection.filter);
    const raw = await this.repository.preview(where, PREVIEW_FLAGGED_LIMIT);
    const byStatus = Object.fromEntries(
      Object.values(RequestStatus).map((status) => [status, 0]),
    ) as Record<RequestStatus, number>;
    for (const group of raw.byStatus) byStatus[group.status] = group.count;
    return { total: raw.total, byStatus, flagged: raw.flagged, flaggedTotal: raw.flaggedTotal };
  }

  /**
   * Идентификаторы, над которыми выполняется операция. В режиме фильтра
   * область пересчитывается на сервере и сверяется с числом, которое видел
   * администратор; список фиксируется в момент сверки (план Р-7).
   */
  private async resolveSelection(selection: RequestsSelection): Promise<string[]> {
    if ('ids' in selection) return selection.ids;
    // Один запрос: по этому же списку и сверка, и выполнение. Запись,
    // появившаяся после чтения списка, в операцию не попадёт. На один
    // больше предела, чтобы понять «слишком много», не читая всё.
    const ids = await this.repository.listScopeIds(selection.filter, BULK_MAX_BY_FILTER + 1);
    // Точное число нужно только для текста ошибки: выполнения в этой ветке нет.
    const total =
      ids.length > BULK_MAX_BY_FILTER
        ? await this.repository.countScope(selection.filter)
        : ids.length;
    assertSelectionMatches(total, selection.expectedTotal);
    return ids;
  }

  private async archiveOrRestoreOne(
    action: 'ARCHIVE' | 'RESTORE',
    id: string,
    actor: Actor,
    operation: { id: string; size: number },
  ): Promise<BulkReportItem> {
    const seesArchive = hasPermission(actor, 'requests.archive.view');
    try {
      let outcome: ArchiveOutcome;
      if (action === 'ARCHIVE') {
        outcome = await this.repository.archive(id, actor.id);
      } else if (seesArchive) {
        outcome = await this.repository.restore(id);
      } else {
        // Без права видеть архив архивной заявки для актора нет.
        outcome = { kind: 'MISSING' };
      }

      if (outcome.kind === 'MISSING') return skipped(id, null, 'NOT_FOUND');
      if (outcome.kind === 'UNCHANGED') {
        if (action === 'ARCHIVE' && !seesArchive) return skipped(id, null, 'NOT_FOUND');
        return skipped(
          id,
          outcome.number,
          action === 'ARCHIVE' ? 'ALREADY_ARCHIVED' : 'NOT_ARCHIVED',
        );
      }

      this.logger.log(
        `event=request_${action === 'ARCHIVE' ? 'archived' : 'restored'} request=${id} number=${outcome.number} actor=${actor.id}`,
      );
      await this.audit.record({
        actorId: actor.id,
        actorRole: actor.role,
        action: action === 'ARCHIVE' ? 'REQUEST_ARCHIVE' : 'REQUEST_RESTORE',
        targetType: 'REQUEST',
        targetId: id,
        targetNumber: outcome.number,
        operationId: operation.id,
        operationSize: operation.size,
        details: { status: outcome.status },
      });
      return done(id, outcome.number);
    } catch (error) {
      this.logger.error(
        `event=request_bulk_item_failed action=${action} request=${id} error=${errorText(error)}`,
      );
      return failed(id);
    }
  }

  /**
   * Удаление заявок навсегда (план Р-4).
   *
   * По каждой заявке: ключи файлов у модуля files, затем транзакция БД
   * (блокировка, ключи смет, снимок, DELETE с каскадом). Сбой одной заявки
   * её не удаляет и не трогает остальные (К-П2.31). Объекты хранилища
   * стираются ПОСЛЕ всех транзакций: сбой хранилища заявку не возвращает,
   * а оставляет строку лога с ключами и текстом ошибки (К-П2.13).
   */
  private async deleteMany(
    ids: string[],
    actor: Actor,
    operation: { id: string; size: number },
  ): Promise<BulkReport> {
    const includeArchived = hasPermission(actor, 'requests.archive.view');
    const items: BulkReportItem[] = [];
    const deleted: Array<{ id: string; snapshot: DeletedRequestSnapshot; keys: string[] }> = [];

    for (const id of ids) {
      try {
        const fileKeys = await this.files.listStorageKeysByRequest(id);
        const snapshot = await this.repository.deleteRequest(id, includeArchived);
        if (!snapshot) {
          items.push(skipped(id, null, 'NOT_FOUND'));
          continue;
        }
        deleted.push({ id, snapshot, keys: [...fileKeys, ...snapshot.quoteKeys] });
        items.push(done(id, snapshot.number));
      } catch (error) {
        this.logger.error(
          `event=request_bulk_item_failed action=DELETE request=${id} error=${errorText(error)}`,
        );
        items.push(failed(id));
      }
    }

    const { failed: failedKeys } = await this.files.deleteObjects(
      deleted.flatMap((entry) => entry.keys),
    );
    const failures = new Map(failedKeys.map((entry) => [entry.key, entry.error]));

    for (const entry of deleted) {
      const notDeleted = entry.keys.filter((key) => failures.has(key));
      const item = items.find((candidate) => candidate.id === entry.id);
      if (item) item.filesNotDeleted = notDeleted.length;
      if (notDeleted.length > 0) {
        const errors = [...new Set(notDeleted.map((key) => failures.get(key)))].join(' | ');
        this.logger.error(
          `event=request_storage_cleanup_failed request=${entry.id} number=${entry.snapshot.number} failed=${notDeleted.length} keys=${notDeleted.join(',')} error=${errors}`,
        );
      }
      this.logger.log(
        `event=request_deleted request=${entry.id} number=${entry.snapshot.number} status=${entry.snapshot.status} objects=${entry.keys.length} actor=${actor.id}`,
      );
      await this.audit.record({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'REQUEST_DELETE',
        targetType: 'REQUEST',
        targetId: entry.id,
        targetNumber: entry.snapshot.number,
        operationId: operation.id,
        operationSize: operation.size,
        details: {
          status: entry.snapshot.status,
          hadQuote: entry.snapshot.hadQuote,
          hadDecision: entry.snapshot.hadDecision,
          filesNotDeleted: notDeleted.length,
        },
      });
    }

    return buildReport('DELETE', items);
  }

  /** Возврат из архива действием клиента: запись в журнал действий. */
  private async recordClientRestore(
    request: RequestWithDecision,
    actor: Pick<Actor, 'id' | 'role'>,
    reason: 'CLIENT_MESSAGE' | 'CLIENT_DECISION',
  ): Promise<void> {
    this.logger.log(`event=request_restored request=${request.id} reason=${reason}`);
    await this.audit.record({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'REQUEST_RESTORE',
      targetType: 'REQUEST',
      targetId: request.id,
      targetNumber: request.number,
      operationId: randomUUID(),
      operationSize: 1,
      details: { reason, status: request.status },
    });
  }

  /** Читать чужую заявку можно только с правом requests.read_all. */
  private canRead(request: Visibility, actor: Actor): boolean {
    return request.userId === actor.id || hasPermission(actor, 'requests.read_all');
  }

  /**
   * Видит ли актор заявку с учётом архива. Архивная заявка без права
   * requests.archive.view для сотрудника не существует; владелец видит
   * свою всегда (архив клиенту не показывается).
   */
  private isVisible(request: Visibility, actor: Pick<Actor, 'id' | 'permissions'>): boolean {
    if (request.archivedAt === null) return true;
    if (request.userId === actor.id) return true;
    return actor.permissions.includes('requests.archive.view');
  }

  // --- внутреннее ----------------------------------------------------------

  private async notifyTransition(
    request: RequestWithDecision,
    to: RequestStatus,
    comment: string | null,
  ): Promise<void> {
    const user = await this.auth.getUserById(request.userId);
    if (!user) return;

    if (to === RequestStatus.NEEDS_INFO) {
      await this.notifications.send({
        type: 'REQUEST_NEEDS_INFO',
        to: user.email,
        locale: user.locale,
        requestNumber: request.number,
        comment: comment ?? '',
      });
    } else if (to === RequestStatus.QUOTE_READY) {
      await this.notifications.send({
        type: 'QUOTE_READY',
        to: user.email,
        locale: user.locale,
        requestNumber: request.number,
      });
    }
  }

  /** Уведомление менеджера о решении клиента (US-6). */
  private async notifyDecision(
    request: RequestWithDecision,
    result: DecisionResult,
  ): Promise<void> {
    const user = await this.auth.getUserById(request.userId);
    if (!user) return;
    await this.notifications.send({
      type: 'DECISION_MADE',
      to: user.email,
      locale: user.locale,
      requestNumber: request.number,
      result,
    });
  }

  private async toDetailView(
    request: RequestWithDecision,
    options: { withActorNames: boolean },
  ): Promise<RequestDetailView> {
    const view = await this.toView(request);
    const [statusLog, comments] = await Promise.all([
      this.getStatusLog(request.id, options),
      this.buildComments(request.id, view.files, { forStaff: options.withActorNames }),
    ]);
    return { ...view, statusLog, comments };
  }

  private async toView(request: RequestWithDecision): Promise<RequestView> {
    const [quote, links] = await Promise.all([
      this.repository.findCurrentQuote(request.id),
      this.repository.listCommentFileLinks([request.id]),
    ]);
    return this.composeView(request, quote, new Set(links.map((link) => link.fileId)));
  }

  /** Список: сметы и вложения переписки читаются одним запросом на весь список. */
  private async toViews(requests: RequestWithDecision[]): Promise<RequestView[]> {
    const ids = requests.map((item) => item.id);
    const [quotes, links] = await Promise.all([
      this.repository.findCurrentQuotes(ids),
      this.repository.listCommentFileLinks(ids),
    ]);
    const byRequestId = new Map(quotes.map((quote) => [quote.requestId, quote]));
    const discussionFileIds = new Set(links.map((link) => link.fileId));
    return Promise.all(
      requests.map((request) =>
        this.composeView(request, byRequestId.get(request.id) ?? null, discussionFileIds),
      ),
    );
  }

  private async composeView(
    request: RequestWithDecision,
    quote: Quote | null,
    discussionFileIds: ReadonlySet<string>,
  ): Promise<RequestView> {
    const [estimate, files] = await Promise.all([
      request.quickEstimateId ? this.pricing.getQuickEstimate(request.quickEstimateId) : null,
      this.files.listByRequest(request.id),
    ]);

    return {
      id: request.id,
      number: request.number,
      userId: request.userId,
      status: request.status,
      address: request.address,
      needsManual: request.needsManual,
      comment: request.comment,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
      estimate,
      // Файл из переписки попадает в общий список файлов заявки с пометкой,
      // откуда он: искать вложение по ленте клиент не должен.
      files: files.map((file) => ({
        ...file,
        source: discussionFileIds.has(file.id) ? ('DISCUSSION' as const) : ('REQUEST' as const),
      })),
      quote: quote ? toQuoteView(quote) : null,
      decision: request.decision
        ? {
            result: request.decision.result,
            reason: request.decision.reason,
            comment: request.decision.comment,
            createdAt: request.decision.createdAt.toISOString(),
          }
        : null,
    };
  }
}

function toQuoteView(quote: Quote): RequestQuoteView {
  return {
    id: quote.id,
    totalAmount: quote.totalAmount,
    createdAt: quote.createdAt.toISOString(),
  };
}

/** Признак архива для ответов сотруднику. */
function archiveFields(request: RequestWithDecision): {
  archivedAt: string | null;
  archivedById: string | null;
} {
  return {
    archivedAt: request.archivedAt ? request.archivedAt.toISOString() : null,
    archivedById: request.archivedById,
  };
}

function transitionActorOf(actor: Actor): TransitionActor {
  if (hasPermission(actor, 'requests.status.change_any')) return 'ADMIN_ANY';
  if (hasPermission(actor, 'requests.status.change')) return 'STAFF';
  return 'CLIENT_OWNER';
}

/** Снимок снятого решения клиента для журнала действий. */
function decisionSnapshot(decision: Decision) {
  return {
    result: decision.result,
    reason: decision.reason,
    comment: decision.comment,
    createdAt: decision.createdAt.toISOString(),
  };
}

function notFound(): AppException {
  return new AppException(404, ErrorCode.NOT_FOUND, 'Request not found');
}

function invalidTransition(from: RequestStatus, to: RequestStatus): AppException {
  return new AppException(
    409,
    ErrorCode.INVALID_STATUS_TRANSITION,
    `Transition ${from} -> ${to} is not allowed`,
  );
}

function decisionAlreadyMade(): AppException {
  return new AppException(409, ErrorCode.DECISION_ALREADY_MADE, 'Decision is already made');
}

function done(id: string, number: number): BulkReportItem {
  return { id, number, result: 'DONE', code: null, filesNotDeleted: 0 };
}

function skipped(
  id: string,
  number: number | null,
  code: 'ALREADY_ARCHIVED' | 'NOT_ARCHIVED' | 'NOT_FOUND',
): BulkReportItem {
  return { id, number, result: 'SKIPPED', code, filesNotDeleted: 0 };
}

function failed(id: string): BulkReportItem {
  return { id, number: null, result: 'FAILED', code: 'INTERNAL_ERROR', filesNotDeleted: 0 };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Роль автора сообщения для клиента: владелец показывается администратором (К-З.8). */
function roleForClient(role: UserRole): UserRole {
  return role === UserRole.SUPER_ADMIN ? UserRole.ADMIN : role;
}
