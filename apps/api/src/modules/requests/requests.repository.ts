import { Injectable } from '@nestjs/common';
import { PrismaService } from '@common/prisma/prisma.service';
import { RequestStatus, UserRole } from '@db/enums';
import type { Comment, Decision, Prisma, Quote, Request, StatusLogEntry } from '@db';

export type RequestWithDecision = Request & { decision: Decision | null };

/** Связь «сообщение — вложение» вместе с заявкой, которой оно принадлежит. */
export interface CommentFileLink {
  commentId: string;
  fileId: string;
  requestId: string;
}

/** Область очереди: вкладка и фильтры. Одна и та же для списка, счёта и массовых операций. */
export interface RequestsScope {
  archived: boolean;
  status?: RequestStatus;
  userIds?: string[];
}

/** Итог архивации или возврата одной заявки. */
export type ArchiveOutcome =
  | { kind: 'DONE'; number: number; status: RequestStatus }
  /** Заявка уже в нужном состоянии. */
  | { kind: 'UNCHANGED'; number: number }
  | { kind: 'MISSING' };

/** Снимок удалённой заявки: для журнала действий и чистки хранилища. */
export interface DeletedRequestSnapshot {
  number: number;
  status: RequestStatus;
  hadQuote: boolean;
  hadDecision: boolean;
  /** Ключи PDF всех версий смет: в таблице files их нет. */
  quoteKeys: string[];
}

/** Строка состава выбора для предпросмотра. */
export interface FlaggedRequest {
  id: string;
  number: number;
  status: RequestStatus;
  hasQuote: boolean;
  hasDecision: boolean;
}

/**
 * Приватный репозиторий модуля requests. Владеет таблицами
 * requests, status_log, decisions, quotes, comments, comment_files.
 */
@Injectable()
export class RequestsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Создание заявки вместе с первой записью журнала — одной транзакцией,
   * но только если пользователь не исчерпал окно антидубля.
   *
   * Инварианта «одна активная заявка» больше нет: заявок может быть несколько.
   * Защиту от двойного нажатия, которую раньше давал частичный уникальный
   * индекс, держит окно `maxPerWindow` за `windowStart`. Счётчик и вставка
   * идут в одной транзакции под advisory-блокировкой по пользователю —
   * иначе параллельные отправки посчитали бы одно и то же значение и
   * проскочили лимит все разом.
   *
   * Архивные заявки в окне считаются (строки на месте), удалённые нет.
   *
   * @returns созданную заявку либо `null`, если лимит исчерпан.
   */
  async createWithLogWithinLimit(
    data: Prisma.RequestUncheckedCreateInput,
    limit: { maxPerWindow: number; windowStart: Date },
  ): Promise<RequestWithDecision | null> {
    return this.prisma.$transaction(async (tx) => {
      // $executeRaw, а не $queryRaw: pg_advisory_xact_lock возвращает void,
      // и десериализовать такую колонку Prisma не умеет.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${data.userId}::text, 0))`;

      const recent = await tx.request.count({
        where: { userId: data.userId, createdAt: { gte: limit.windowStart } },
      });
      if (recent >= limit.maxPerWindow) return null;

      const created = await tx.request.create({ data });
      await tx.statusLogEntry.create({
        data: {
          requestId: created.id,
          fromStatus: null,
          toStatus: created.status,
          actorId: created.userId,
        },
      });
      return { ...created, decision: null };
    });
  }

  async findById(id: string): Promise<RequestWithDecision | null> {
    return this.prisma.request.findUnique({ where: { id }, include: { decision: true } });
  }

  /** Заявки клиента, свежие изменения первыми; порядок «важное вперёд» — в сервисе. */
  async listByUser(userId: string): Promise<RequestWithDecision[]> {
    return this.prisma.request.findMany({
      where: { userId },
      include: { decision: true },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async countActiveByUser(
    userId: string,
    activeStatuses: readonly RequestStatus[],
  ): Promise<number> {
    return this.prisma.request.count({
      where: { userId, status: { in: [...activeStatuses] } },
    });
  }

  /**
   * Страница очереди. Порядок стабилен между страницами: при равной дате
   * создания решает номер (К-П2.37), иначе «выбрать страницу» на соседних
   * страницах пересекалось бы или теряло строки.
   */
  async list(params: {
    scope: RequestsScope;
    skip: number;
    take: number;
    sortDirection: 'asc' | 'desc';
  }): Promise<{ items: RequestWithDecision[]; total: number }> {
    const where = scopeWhere(params.scope);
    const [items, total] = await Promise.all([
      this.prisma.request.findMany({
        where,
        include: { decision: true },
        orderBy: [{ createdAt: params.sortDirection }, { number: params.sortDirection }],
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.request.count({ where }),
    ]);
    return { items, total };
  }

  /** Сколько заявок в области (вкладка и фильтры). */
  async countScope(scope: RequestsScope): Promise<number> {
    return this.prisma.request.count({ where: scopeWhere(scope) });
  }

  /** Идентификаторы области в порядке очереди по умолчанию: новые сверху. */
  async listScopeIds(scope: RequestsScope, take: number): Promise<string[]> {
    const rows = await this.prisma.request.findMany({
      where: scopeWhere(scope),
      select: { id: true },
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      take,
    });
    return rows.map((row) => row.id);
  }

  /** Размер вкладок целиком, без фильтров статуса и телефона. */
  async countTabs(): Promise<{ active: number; archived: number }> {
    const [active, archived] = await Promise.all([
      this.prisma.request.count({ where: { archivedAt: null } }),
      this.prisma.request.count({ where: { archivedAt: { not: null } } }),
    ]);
    return { active, archived };
  }

  /**
   * Состав выбора для диалога подтверждения: разбивка по статусам и заявки
   * со сметой или решением клиента (первые `flaggedTake` по убыванию номера).
   */
  async preview(
    where: Prisma.RequestWhereInput,
    flaggedTake: number,
  ): Promise<{
    total: number;
    byStatus: Array<{ status: RequestStatus; count: number }>;
    flagged: FlaggedRequest[];
    flaggedTotal: number;
  }> {
    const flaggedWhere: Prisma.RequestWhereInput = {
      AND: [where, { OR: [{ quotes: { some: {} } }, { decision: { isNot: null } }] }],
    };
    const [groups, flaggedRows, flaggedTotal] = await Promise.all([
      this.prisma.request.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.request.findMany({
        where: flaggedWhere,
        select: {
          id: true,
          number: true,
          status: true,
          decision: { select: { id: true } },
          _count: { select: { quotes: true } },
        },
        orderBy: { number: 'desc' },
        take: flaggedTake,
      }),
      this.prisma.request.count({ where: flaggedWhere }),
    ]);
    const byStatus = groups.map((group) => ({ status: group.status, count: group._count._all }));
    return {
      total: byStatus.reduce((sum, group) => sum + group.count, 0),
      byStatus,
      flagged: flaggedRows.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status,
        hasQuote: row._count.quotes > 0,
        hasDecision: row.decision !== null,
      })),
      flaggedTotal,
    };
  }

  // --- архив ---------------------------------------------------------------

  /**
   * Отправляет заявку в архив.
   *
   * Сырой SQL, а не `request.update`: у модели `@updatedAt`, а архив не
   * должен трогать `updated_at` (кабинет клиента сортирует по нему, клиент
   * архивацию не видит, К-П2.1). Условие `archived_at IS NULL` в самом UPDATE
   * делает операцию идемпотентной и безопасной при гонке двух админов.
   */
  async archive(id: string, actorId: string): Promise<ArchiveOutcome> {
    const rows = await this.prisma.$queryRaw<Array<{ number: number; status: RequestStatus }>>`
      UPDATE "requests"
         SET "archived_at" = CURRENT_TIMESTAMP, "archived_by_id" = ${actorId}::uuid
       WHERE "id" = ${id}::uuid AND "archived_at" IS NULL
      RETURNING "number", "status"`;
    if (rows[0]) return { kind: 'DONE', number: rows[0].number, status: rows[0].status };
    return this.unchangedOrMissing(id);
  }

  /**
   * Возвращает заявку из архива. `updated_at` не трогается по той же
   * причине, что и при архивации; статус остаётся прежним (К-П2.6).
   */
  async restore(id: string): Promise<ArchiveOutcome> {
    const rows = await this.prisma.$queryRaw<Array<{ number: number; status: RequestStatus }>>`
      UPDATE "requests"
         SET "archived_at" = NULL, "archived_by_id" = NULL
       WHERE "id" = ${id}::uuid AND "archived_at" IS NOT NULL
      RETURNING "number", "status"`;
    if (rows[0]) return { kind: 'DONE', number: rows[0].number, status: rows[0].status };
    return this.unchangedOrMissing(id);
  }

  private async unchangedOrMissing(id: string): Promise<ArchiveOutcome> {
    const current = await this.prisma.request.findUnique({
      where: { id },
      select: { number: true },
    });
    return current ? { kind: 'UNCHANGED', number: current.number } : { kind: 'MISSING' };
  }

  // --- удаление ------------------------------------------------------------

  /**
   * Удаляет заявку целиком.
   *
   * Строка блокируется (`FOR UPDATE`), снимок для журнала и ключи смет
   * читаются под блокировкой, затем `DELETE`: каскад БД убирает status_log,
   * decisions, quotes, comments, comment_files и files. Объекты хранилища
   * удаляет вызывающий ПОСЛЕ коммита: строка БД, указывающая на стёртый
   * файл, хуже осиротевшего объекта (К-П2.13).
   *
   * @param includeArchived false: архивная заявка для актора не существует
   * @returns снимок удалённой заявки либо null, если удалять нечего
   */
  async deleteRequest(
    id: string,
    includeArchived: boolean,
  ): Promise<DeletedRequestSnapshot | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ number: number; status: RequestStatus; archived: boolean }>
      >`SELECT "number", "status", "archived_at" IS NOT NULL AS "archived"
          FROM "requests" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = locked[0];
      if (!row) return null;
      if (row.archived && !includeArchived) return null;

      const [quotes, decision] = await Promise.all([
        tx.quote.findMany({ where: { requestId: id }, select: { fileKey: true } }),
        tx.decision.findUnique({ where: { requestId: id }, select: { id: true } }),
      ]);
      await tx.$executeRaw`DELETE FROM "requests" WHERE "id" = ${id}::uuid`;
      return {
        number: row.number,
        status: row.status,
        hadQuote: quotes.length > 0,
        hadDecision: decision !== null,
        quoteKeys: quotes.map((quote) => quote.fileKey),
      };
    });
  }

  // --- статусы -------------------------------------------------------------

  /**
   * Смена статуса и запись журнала — атомарно.
   *
   * Запись идёт с условием `status = from`: если статус успел смениться
   * параллельно (второй админ, решение клиента), ноль строк, ничего не
   * записано, вызывающий отвечает 409. Поэтому `from_status` в журнале
   * всегда правдив (К-П3.7).
   *
   * `dropDecision`: выход администратора из ACCEPTED/REJECTED. Решение
   * клиента удаляется в той же транзакции, иначе клиент застрянет на
   * «вы приняли» при другом статусе и не сможет решить заново (К-П3.6).
   *
   * @returns заявку и снятое решение либо null, если статус уже не `from`
   */
  async transition(params: {
    requestId: string;
    from: RequestStatus;
    to: RequestStatus;
    actorId: string;
    comment: string | null;
    manual: boolean;
    dropDecision: boolean;
  }): Promise<{ request: RequestWithDecision; removedDecision: Decision | null } | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.request.updateMany({
        where: { id: params.requestId, status: params.from },
        // requests.comment принадлежит клиенту (его комментарий к заявке) и
        // сменой статуса не трогается: комментарий перехода живёт в status_log.
        data: { status: params.to },
      });
      if (count === 0) return null;

      let removedDecision: Decision | null = null;
      if (params.dropDecision) {
        removedDecision = await tx.decision.findUnique({ where: { requestId: params.requestId } });
        if (removedDecision) {
          await tx.decision.delete({ where: { id: removedDecision.id } });
        }
      }

      await tx.statusLogEntry.create({
        data: {
          requestId: params.requestId,
          fromStatus: params.from,
          toStatus: params.to,
          actorId: params.actorId,
          comment: params.comment,
          isManual: params.manual,
        },
      });
      const request = await tx.request.findUniqueOrThrow({
        where: { id: params.requestId },
        include: { decision: true },
      });
      return { request, removedDecision };
    });
  }

  /**
   * Решение клиента и перевод заявки в терминальный статус — атомарно.
   *
   * Условие `status = from` то же, что у смены статуса: проигравший в гонке
   * с администратором получает 409, а не затирает чужой переход. Архивная
   * заявка в той же транзакции возвращается в «Активные»: решение клиента
   * не должно пролежать во вкладке, которую никто не открывает.
   *
   * @returns заявку и признак возврата из архива либо null, если статус уже не `from`
   */
  async createDecision(params: {
    requestId: string;
    from: RequestStatus;
    to: RequestStatus;
    actorId: string;
    data: Prisma.DecisionUncheckedCreateInput;
  }): Promise<{ request: RequestWithDecision; restored: boolean } | null> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.request.updateMany({
        where: { id: params.requestId, status: params.from },
        data: { status: params.to },
      });
      if (count === 0) return null;
      await tx.decision.create({ data: params.data });
      await tx.statusLogEntry.create({
        data: {
          requestId: params.requestId,
          fromStatus: params.from,
          toStatus: params.to,
          actorId: params.actorId,
        },
      });
      const restored = await unarchiveIn(tx, params.requestId);
      const request = await tx.request.findUniqueOrThrow({
        where: { id: params.requestId },
        include: { decision: true },
      });
      return { request, restored };
    });
  }

  async findDecision(requestId: string): Promise<Decision | null> {
    return this.prisma.decision.findUnique({ where: { requestId } });
  }

  async listStatusLog(requestId: string): Promise<StatusLogEntry[]> {
    return this.prisma.statusLogEntry.findMany({
      where: { requestId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Новая смета становится актуальной, предыдущая сохраняется с
   * is_current = false: «сметчик загрузил смету не в ту заявку» решается
   * заменой файла, а не удалением истории (MVP §7).
   */
  async createQuote(data: Prisma.QuoteUncheckedCreateInput): Promise<Quote> {
    return this.prisma.$transaction(async (tx) => {
      await tx.quote.updateMany({
        where: { requestId: data.requestId, isCurrent: true },
        data: { isCurrent: false },
      });
      return tx.quote.create({ data: { ...data, isCurrent: true } });
    });
  }

  async findCurrentQuote(requestId: string): Promise<Quote | null> {
    return this.prisma.quote.findFirst({ where: { requestId, isCurrent: true } });
  }

  /** Актуальные сметы пачкой — чтобы список кабинета не делал запрос на строку. */
  async findCurrentQuotes(requestIds: string[]): Promise<Quote[]> {
    if (requestIds.length === 0) return [];
    return this.prisma.quote.findMany({
      where: { requestId: { in: requestIds }, isCurrent: true },
    });
  }

  // --- обсуждение ----------------------------------------------------------

  /**
   * Сообщение вместе со ссылками на вложения — одной транзакцией: сообщение
   * без своих файлов в ленте выглядит как потерянный чертёж.
   *
   * `restoreFromArchive`: пишет владелец заявки. Если заявка в архиве, она в
   * той же транзакции возвращается в «Активные» (К-П2.21): сообщение клиента
   * не должно потеряться за вкладкой, которую никто не открывает.
   *
   * Метода изменения и удаления сообщения здесь нет намеренно: лента
   * append-only. Удаление заявки целиком (каскадом) правкой ленты не является.
   */
  async createComment(params: {
    requestId: string;
    authorId: string;
    authorRole: UserRole;
    text: string;
    fileIds: string[];
    restoreFromArchive: boolean;
  }): Promise<{ comment: Comment; restored: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const comment = await tx.comment.create({
        data: {
          requestId: params.requestId,
          authorId: params.authorId,
          authorRole: params.authorRole,
          text: params.text,
        },
      });
      if (params.fileIds.length > 0) {
        await tx.commentFile.createMany({
          data: params.fileIds.map((fileId) => ({ commentId: comment.id, fileId })),
          skipDuplicates: true,
        });
      }
      const restored = params.restoreFromArchive ? await unarchiveIn(tx, params.requestId) : false;
      return { comment, restored };
    });
  }

  /** Лента заявки: от старых сообщений к новым. */
  async listComments(requestId: string): Promise<Comment[]> {
    return this.prisma.comment.findMany({
      where: { requestId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Связи «сообщение — вложение» для набора заявок. Одним запросом: нужен
   * и списку кабинета (пометка «из переписки» у файлов), и карточке.
   */
  async listCommentFileLinks(requestIds: string[]): Promise<CommentFileLink[]> {
    if (requestIds.length === 0) return [];
    const rows = await this.prisma.commentFile.findMany({
      where: { comment: { requestId: { in: requestIds } } },
      select: { commentId: true, fileId: true, comment: { select: { requestId: true } } },
    });
    return rows.map((row) => ({
      commentId: row.commentId,
      fileId: row.fileId,
      requestId: row.comment.requestId,
    }));
  }
}

/** Условие области очереди. Пустой список пользователей не совпадает ни с чем. */
export function scopeWhere(scope: RequestsScope): Prisma.RequestWhereInput {
  return {
    archivedAt: scope.archived ? { not: null } : null,
    ...(scope.status ? { status: scope.status } : {}),
    ...(scope.userIds ? { userId: { in: scope.userIds } } : {}),
  };
}

/** Снимает архив внутри транзакции, не трогая updated_at. */
async function unarchiveIn(tx: Prisma.TransactionClient, requestId: string): Promise<boolean> {
  const changed = await tx.$executeRaw`
    UPDATE "requests" SET "archived_at" = NULL, "archived_by_id" = NULL
     WHERE "id" = ${requestId}::uuid AND "archived_at" IS NOT NULL`;
  return changed > 0;
}
