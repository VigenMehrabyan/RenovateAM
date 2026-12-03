import { Injectable } from '@nestjs/common';
import { PrismaService } from '@common/prisma/prisma.service';
import type { ChatAnswerSource, ChatRole, Locale } from '@db/enums';
import type { ChatMessage, ChatSession, Prisma } from '@db';

/** Новое сообщение разговора в том виде, в котором его пишет сервис. */
export interface NewMessage {
  role: ChatRole;
  text: string;
  entryId: string | null;
  /** Чем получен текст ответа бота. Для сообщений посетителя `null`. */
  answerSource: ChatAnswerSource | null;
}

/**
 * Значения, которые считаются обращением к модели.
 *
 * Неудачная попытка — такое же обращение, за которое заплачено, поэтому в
 * дневной счёт она входит наравне с удачной.
 */
const MODEL_CALLS: ChatAnswerSource[] = ['MODEL', 'MODEL_FAILED'];

/** Снимок удалённого лида для журнала действий: без контактов. */
export interface DeletedLeadSnapshot {
  handled: boolean;
  handoffRequested: boolean;
  messages: number;
  /** Сколько обращений к модели перенесено в chat_deleted_model_calls. */
  modelCalls: number;
}

/** Строка выбора лидов: идентификатор и признаки для предпросмотра. */
export interface LeadsPreviewCounts {
  total: number;
  unhandled: number;
  handoffUnhandled: number;
}

/**
 * Лид: сессия с контактами или с просьбой позвать человека. Только такие
 * видны в списке, и только их затрагивает удаление (решение 7а.11).
 */
function leadWhere(handled?: boolean): Prisma.ChatSessionWhereInput {
  return {
    OR: [{ leadCapturedAt: { not: null } }, { handoffRequestedAt: { not: null } }],
    ...(handled === undefined ? {} : handled ? { handledAt: { not: null } } : { handledAt: null }),
  };
}

/**
 * Приватный репозиторий модуля chat. Владеет chat_sessions, chat_messages и
 * chat_deleted_model_calls.
 */
@Injectable()
export class ChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createSession(data: {
    locale: Locale;
    userId: string | null;
    pageUrl: string | null;
  }): Promise<ChatSession> {
    return this.prisma.chatSession.create({ data });
  }

  async findSession(id: string): Promise<ChatSession | null> {
    return this.prisma.chatSession.findUnique({ where: { id } });
  }

  async updateSession(id: string, data: Prisma.ChatSessionUpdateInput): Promise<ChatSession> {
    return this.prisma.chatSession.update({ where: { id }, data });
  }

  /**
   * Пишет сообщения разговора и сдвигает `last_message_at` одной транзакцией.
   *
   * Иначе разговор может оказаться без ответа бота (упали между вставками)
   * или свежим без новых сообщений — а по `last_message_at` строится очередь
   * менеджера.
   */
  async appendMessages(
    sessionId: string,
    messages: NewMessage[],
    at: Date,
  ): Promise<ChatMessage[]> {
    return this.prisma.$transaction(async (tx) => {
      const created: ChatMessage[] = [];
      for (const message of messages) {
        created.push(
          await tx.chatMessage.create({
            data: {
              sessionId,
              role: message.role,
              text: message.text,
              entryId: message.entryId,
              answerSource: message.answerSource,
            },
          }),
        );
      }
      await tx.chatSession.update({ where: { id: sessionId }, data: { lastMessageAt: at } });
      return created;
    });
  }

  async countVisitorMessages(sessionId: string): Promise<number> {
    return this.prisma.chatMessage.count({ where: { sessionId, role: 'VISITOR' } });
  }

  /**
   * Сколько раз за сутки обращались к языковой модели (docs/CHAT.md §8).
   *
   * Счётчик живёт не в памяти процесса, а в самих сообщениях: перезапуск
   * контейнера и второй экземпляр приложения видят один и тот же расход,
   * а отдельной таблицы счётчиков для этого не нужно.
   */
  async countModelCalls(since: Date): Promise<number> {
    const [live, deleted] = await Promise.all([
      this.prisma.chatMessage.count({
        where: { answerSource: { in: MODEL_CALLS }, createdAt: { gte: since } },
      }),
      // Обращения удалённых разговоров: удаление лида не возвращает деньги
      // в дневной лимит (К-П4.7). Сутки UTC, как и `since` у вызывающего.
      this.prisma.$queryRaw<Array<{ calls: number }>>`
        SELECT COALESCE(SUM("calls"), 0)::int AS "calls"
          FROM "chat_deleted_model_calls"
         WHERE "day" >= (${since}::timestamptz AT TIME ZONE 'UTC')::date`,
    ]);
    return live + (deleted[0]?.calls ?? 0);
  }

  /** Последние реплики разговора в прямом порядке — контекст для модели. */
  async listRecentMessages(sessionId: string, take: number): Promise<ChatMessage[]> {
    const messages = await this.prisma.chatMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return messages.reverse();
  }

  /** Первый вопрос посетителя — он уходит менеджеру и в строку списка лидов. */
  async findFirstVisitorMessage(sessionId: string): Promise<ChatMessage | null> {
    return this.prisma.chatMessage.findFirst({
      where: { sessionId, role: 'VISITOR' },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Последнее сообщение разговора — чем бы оно ни было. */
  async findLastMessage(sessionId: string): Promise<ChatMessage | null> {
    return this.prisma.chatMessage.findFirst({
      where: { sessionId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listMessages(sessionId: string): Promise<ChatMessage[]> {
    return this.prisma.chatMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Страница списка лидов, новые сверху.
   *
   * В список попадают только сессии с контактами ИЛИ с запросом человека:
   * разговоры анонимов, ушедших после первого вопроса, менеджеру не нужны
   * (docs/CHAT.md §5.2).
   */
  async listLeads(params: {
    handled?: boolean;
    skip: number;
    take: number;
  }): Promise<{ rows: ChatSession[]; total: number }> {
    const where = leadWhere(params.handled);

    const [rows, total] = await Promise.all([
      this.prisma.chatSession.findMany({
        where,
        // Вторичный ключ: порядок стабилен между страницами (К-П2.37).
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.chatSession.count({ where }),
    ]);
    return { rows, total };
  }

  /**
   * Первые вопросы сразу для нескольких разговоров: список лидов иначе
   * сделал бы по запросу на строку.
   */
  async firstVisitorMessages(sessionIds: string[]): Promise<Map<string, string>> {
    if (sessionIds.length === 0) return new Map();
    const messages = await this.prisma.chatMessage.findMany({
      where: { sessionId: { in: sessionIds }, role: 'VISITOR' },
      orderBy: { createdAt: 'asc' },
      select: { sessionId: true, text: true },
    });
    const first = new Map<string, string>();
    for (const message of messages) {
      if (!first.has(message.sessionId)) first.set(message.sessionId, message.text);
    }
    return first;
  }

  // --- удаление лидов ------------------------------------------------------

  async countLeads(handled?: boolean): Promise<number> {
    return this.prisma.chatSession.count({ where: leadWhere(handled) });
  }

  /** Идентификаторы лидов по фильтру в порядке списка. */
  async listLeadIds(handled: boolean | undefined, take: number): Promise<string[]> {
    const rows = await this.prisma.chatSession.findMany({
      where: leadWhere(handled),
      select: { id: true },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take,
    });
    return rows.map((row) => row.id);
  }

  /** Состав выбора лидов для диалога подтверждения. Не-лиды в число не входят. */
  async previewLeads(
    selection: { ids: string[] } | { handled?: boolean },
  ): Promise<LeadsPreviewCounts> {
    const base =
      'ids' in selection
        ? { AND: [leadWhere(), { id: { in: selection.ids } }] }
        : leadWhere(selection.handled);
    const [total, unhandled, handoffUnhandled] = await Promise.all([
      this.prisma.chatSession.count({ where: base }),
      this.prisma.chatSession.count({ where: { AND: [base, { handledAt: null }] } }),
      this.prisma.chatSession.count({
        where: { AND: [base, { handledAt: null }, { handoffRequestedAt: { not: null } }] },
      }),
    ]);
    return { total, unhandled, handoffUnhandled };
  }

  /**
   * Удаляет лид вместе с сообщениями (каскад БД), одной транзакцией.
   *
   * Сессия блокируется (`FOR UPDATE`): сообщение посетителя, пришедшее в этот
   * момент, ждёт блокировку и затем падает на внешнем ключе, а не пишется в
   * удаляемый разговор. Обращения к модели из его сообщений переносятся по
   * дням UTC в chat_deleted_model_calls в той же транзакции: иначе удаление
   * «вернуло» бы их в дневной лимит (К-П4.7). Переносится всё, а не только
   * сегодняшнее, чтобы расход по дням не врал.
   *
   * @returns снимок без контактов либо null, если лида нет (или это не лид)
   */
  async deleteLead(id: string): Promise<DeletedLeadSnapshot | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ handled: boolean; handoff: boolean }>>`
        SELECT "handled_at" IS NOT NULL AS "handled",
               "handoff_requested_at" IS NOT NULL AS "handoff"
          FROM "chat_sessions"
         WHERE "id" = ${id}::uuid
           AND ("lead_captured_at" IS NOT NULL OR "handoff_requested_at" IS NOT NULL)
         FOR UPDATE`;
      const row = locked[0];
      if (!row) return null;

      const counts = await tx.$queryRaw<Array<{ messages: number; calls: number }>>`
        SELECT COUNT(*)::int AS "messages",
               COUNT(*) FILTER (WHERE "answer_source" IN ('MODEL', 'MODEL_FAILED'))::int AS "calls"
          FROM "chat_messages" WHERE "session_id" = ${id}::uuid`;
      await tx.$executeRaw`
        INSERT INTO "chat_deleted_model_calls" ("day", "calls")
        SELECT ("created_at" AT TIME ZONE 'UTC')::date, COUNT(*)::int
          FROM "chat_messages"
         WHERE "session_id" = ${id}::uuid AND "answer_source" IN ('MODEL', 'MODEL_FAILED')
         GROUP BY 1
        ON CONFLICT ("day") DO UPDATE
          SET "calls" = "chat_deleted_model_calls"."calls" + EXCLUDED."calls"`;
      await tx.$executeRaw`DELETE FROM "chat_sessions" WHERE "id" = ${id}::uuid`;

      return {
        handled: row.handled,
        handoffRequested: row.handoff,
        messages: counts[0]?.messages ?? 0,
        modelCalls: counts[0]?.calls ?? 0,
      };
    });
  }
}
