import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DATABASE_AVAILABLE,
  createStaff,
  createTestContext,
  url,
  waitForLockWaiter,
  type TestContext,
  type TestUser,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';
import { vi } from 'vitest';
import { ChatRepository } from '../src/modules/chat/chat.repository';
import { startOfUtcDay } from '../src/modules/chat/llm/chat-llm.service';

/** Удаление лидов чата (план Р-6, К-П4.*). */
describe.skipIf(!DATABASE_AVAILABLE)('удаление лидов чата (интеграция)', () => {
  let context: TestContext;
  let admin: TestUser;
  let estimator: TestUser;

  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });
  beforeEach(async () => {
    await context.reset();
    admin = await createStaff(context, UserRole.ADMIN);
    estimator = await createStaff(context, UserRole.ESTIMATOR);
  });

  const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.accessToken}` });

  const CONTACTS = { name: 'Ани Петросян', email: 'ani.lead@example.com', phone: '+37499099457' };

  async function startSession(): Promise<string> {
    const response = await context
      .http()
      .post(url('/chat/sessions'))
      .send({ locale: 'RU' })
      .expect(201);
    return response.body.sessionId as string;
  }

  /** Лид: разговор с контактами; по желанию с просьбой позвать человека и отметкой. */
  async function newLead(options: { handoff?: boolean; handled?: boolean } = {}) {
    const id = await startSession();
    await context
      .http()
      .post(url(`/chat/sessions/${id}/messages`))
      .send({ text: 'Сколько стоит ремонт?' })
      .expect(200);
    await context
      .http()
      .post(url(`/chat/sessions/${id}/contacts`))
      .send(CONTACTS)
      .expect(200);
    if (options.handoff) {
      await context
        .http()
        .post(url(`/chat/sessions/${id}/handoff`))
        .expect(200);
    }
    if (options.handled) {
      await context
        .http()
        .post(url(`/admin/chat/sessions/${id}/handled`))
        .set(auth(admin))
        .expect(200);
    }
    return id;
  }

  /** Ответы модели в разговоре: сегодня и вчера (UTC). */
  async function addModelAnswers(sessionId: string, today: number, yesterday: number) {
    await context.db.query(
      `INSERT INTO "chat_messages" ("id","session_id","role","text","answer_source","created_at")
       SELECT gen_random_uuid(), $1::uuid, 'BOT'::"ChatRole", 'ответ', CASE WHEN g % 2 = 0 THEN 'MODEL' ELSE 'MODEL_FAILED' END::"ChatAnswerSource", now()
         FROM generate_series(1, $2) AS g
       UNION ALL
       SELECT gen_random_uuid(), $1::uuid, 'BOT'::"ChatRole", 'ответ', 'MODEL'::"ChatAnswerSource", now() - interval '1 day'
         FROM generate_series(1, $3) AS g`,
      [sessionId, today, yesterday],
    );
  }

  function bulk(action: 'delete' | 'preview', body: unknown, user: TestUser = admin) {
    return context
      .http()
      .post(url(`/admin/chat/sessions/bulk/${action}`))
      .set(auth(user))
      .send(body as object);
  }

  async function sessionExists(id: string): Promise<boolean> {
    return (
      (await context.db.query('SELECT 1 FROM "chat_sessions" WHERE "id" = $1', [id])).rowCount === 1
    );
  }

  it('удаление стирает разговор и все сообщения; не-лид по ids пропускается и цел (К-П4.3, К-П4.5)', async () => {
    const lead = await newLead();
    const anonymous = await startSession();

    const report = await bulk('delete', { ids: [lead, anonymous] }).expect(200);
    expect(report.body).toEqual({
      action: 'DELETE',
      done: 1,
      skipped: 1,
      failed: 0,
      items: [
        { id: lead, number: null, result: 'DONE', code: null, filesNotDeleted: 0 },
        { id: anonymous, number: null, result: 'SKIPPED', code: 'NOT_FOUND', filesNotDeleted: 0 },
      ],
    });
    expect(await sessionExists(lead)).toBe(false);
    expect(
      (await context.db.query('SELECT 1 FROM "chat_messages" WHERE "session_id" = $1', [lead]))
        .rowCount,
    ).toBe(0);
    expect(await sessionExists(anonymous)).toBe(true);

    await context
      .http()
      .get(url(`/admin/chat/sessions/${lead}`))
      .set(auth(admin))
      .expect(404);
    const again = await bulk('delete', { ids: [lead] }).expect(200);
    expect(again.body.items[0]).toMatchObject({ result: 'SKIPPED', code: 'NOT_FOUND' });
  });

  it('удаление не уменьшает дневной расход модели (К-П4.7)', async () => {
    const lead = await newLead();
    const other = await newLead();
    await addModelAnswers(lead, 5, 3);
    await addModelAnswers(other, 2, 0);
    const repository = context.app.get(ChatRepository);
    const today = startOfUtcDay(new Date());
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);

    const before = await repository.countModelCalls(today);
    const beforeSinceYesterday = await repository.countModelCalls(yesterday);
    expect(before).toBe(7);

    await bulk('delete', { ids: [lead] }).expect(200);

    expect(await repository.countModelCalls(today)).toBe(before);
    expect(await repository.countModelCalls(yesterday)).toBe(beforeSinceYesterday);
    const { rows } = await context.db.query<{ calls: number }>(
      'SELECT "calls" FROM "chat_deleted_model_calls" ORDER BY "day"',
    );
    expect(rows.map((row) => row.calls)).toEqual([3, 5]);

    // Второе удаление в тот же день складывается с первым.
    await bulk('delete', { ids: [other] }).expect(200);
    expect(await repository.countModelCalls(today)).toBe(before);
  });

  it('фильтр «обработан»: удаляет только свою часть; {} все лиды, но не анонимов (К-П4.5)', async () => {
    const handled = await newLead({ handled: true });
    const fresh = await newLead();
    const anonymous = await startSession();

    const byHandled = await bulk('delete', {
      filter: { handled: true },
      expectedTotal: 1,
    }).expect(200);
    expect(byHandled.body.items.map((item: { id: string }) => item.id)).toEqual([handled]);
    expect(await sessionExists(fresh)).toBe(true);

    const changed = await bulk('delete', { filter: {}, expectedTotal: 2 }).expect(409);
    expect(changed.body.error).toMatchObject({
      code: 'SELECTION_CHANGED',
      details: [{ field: 'total', code: 'MISMATCH', value: 1 }],
    });
    expect(await sessionExists(fresh)).toBe(true);

    await bulk('delete', { filter: {}, expectedTotal: 1 }).expect(200);
    expect(await sessionExists(fresh)).toBe(false);
    expect(await sessionExists(anonymous)).toBe(true);
  });

  it('список лидов фиксируется в момент сверки: лид, появившийся до чтения списка, даёт 409 и не удаляется', async () => {
    const first = await newLead();
    const repository = context.app.get(ChatRepository);
    const original = repository.listLeadIds.bind(repository);
    let late = '';
    const spy = vi.spyOn(repository, 'listLeadIds').mockImplementation(async (...args) => {
      const { rows } = await context.db.query<{ id: string }>(
        `INSERT INTO "chat_sessions" ("id","locale","lead_captured_at","last_message_at","created_at")
         VALUES (gen_random_uuid(), 'RU', now(), now(), now()) RETURNING "id"`,
      );
      late = rows[0]!.id;
      return original(...args);
    });
    try {
      const response = await bulk('delete', { filter: {}, expectedTotal: 1 }).expect(409);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(response.body.error.details).toEqual([{ field: 'total', code: 'MISMATCH', value: 2 }]);
    } finally {
      spy.mockRestore();
    }
    expect(await sessionExists(first)).toBe(true);
    expect(await sessionExists(late)).toBe(true);
  });

  it('посетитель пишет в разговор, удалённый в этот момент: 404 CHAT_SESSION_NOT_FOUND, не 500 (К-П4.9)', async () => {
    const lead = await newLead();
    await context.db.query('BEGIN');
    await context.db.query('SELECT 1 FROM "chat_sessions" WHERE "id" = $1 FOR UPDATE', [lead]);
    const pending = context
      .http()
      .post(url(`/chat/sessions/${lead}/messages`))
      .send({ text: 'А сроки?' })
      .then((response) => response);
    try {
      await waitForLockWaiter(context.db);
      await context.db.query('DELETE FROM "chat_sessions" WHERE "id" = $1', [lead]);
    } finally {
      await context.db.query('COMMIT');
    }
    const response = await pending;
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('CHAT_SESSION_NOT_FOUND');

    // И после удаления через админку: контакты и просьба позвать человека тоже 404.
    const other = await newLead();
    await bulk('delete', { ids: [other] }).expect(200);
    for (const [path, body] of [
      [`/chat/sessions/${other}/messages`, { text: 'Алло' }],
      [`/chat/sessions/${other}/contacts`, CONTACTS],
      [`/chat/sessions/${other}/handoff`, {}],
    ] as const) {
      const gone = await context.http().post(url(path)).send(body);
      expect(gone.status, path).toBe(404);
      expect(gone.body.error.code, path).toBe('CHAT_SESSION_NOT_FOUND');
    }
  });

  it('журнал действий: идентификатор и числа, без контактов (К-П4.11)', async () => {
    const lead = await newLead({ handoff: true });
    await bulk('delete', { ids: [lead] }).expect(200);
    const { rows } = await context.db.query<{
      action: string;
      target_type: string;
      target_id: string;
      target_number: number | null;
      actor_id: string;
      details: Record<string, unknown>;
    }>('SELECT * FROM "admin_actions"');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'CHAT_LEAD_DELETE',
      target_type: 'CHAT_SESSION',
      target_id: lead,
      target_number: null,
      actor_id: admin.id,
      details: { handled: false, handoffRequested: true },
    });
    expect(rows[0]!.details.messages).toBeGreaterThan(0);
    const text = JSON.stringify(rows[0]);
    for (const value of [CONTACTS.name, CONTACTS.email, CONTACTS.phone, 'Сколько стоит']) {
      expect(text).not.toContain(value);
    }
  });

  it('предпросмотр: всего, не обработано, просили человека и не обработано; ничего не меняет', async () => {
    await newLead({ handled: true });
    await newLead();
    const asked = await newLead({ handoff: true });
    await newLead({ handoff: true, handled: true });
    const anonymous = await startSession();

    const all = await bulk('preview', { filter: {} }).expect(200);
    expect(all.body).toEqual({ total: 4, unhandled: 2, handoffUnhandled: 1 });
    const fresh = await bulk('preview', { filter: { handled: false } }).expect(200);
    expect(fresh.body).toEqual({ total: 2, unhandled: 2, handoffUnhandled: 1 });
    const byIds = await bulk('preview', { ids: [asked, anonymous] }).expect(200);
    expect(byIds.body).toEqual({ total: 1, unhandled: 1, handoffUnhandled: 1 });
    expect((await context.db.query('SELECT 1 FROM "chat_sessions"')).rowCount).toBe(5);
  });

  it('сметчик удалять не может: 403; ошибки тела дают 422 с кодом поля (К-П4.10)', async () => {
    const lead = await newLead();
    await bulk('delete', { ids: [lead] }, estimator).expect(403);
    await bulk('preview', { ids: [lead] }, estimator).expect(403);
    expect(await sessionExists(lead)).toBe(true);

    const cases: Array<[unknown, { field: string; code: string }]> = [
      [
        { filter: { handled: 'yes' }, expectedTotal: 1 },
        { field: 'filter.handled', code: 'INVALID' },
      ],
      [{ filter: {} }, { field: 'expectedTotal', code: 'REQUIRED' }],
      [{ ids: [lead, lead] }, { field: 'ids', code: 'DUPLICATE' }],
      [{}, { field: 'selection', code: 'REQUIRED' }],
    ];
    for (const [body, detail] of cases) {
      const response = await bulk('delete', body).expect(422);
      expect(response.body.error.details).toContainEqual(detail);
    }
    expect(await sessionExists(lead)).toBe(true);
  });
});
