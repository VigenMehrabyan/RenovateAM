import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADDRESS,
  DATABASE_AVAILABLE,
  createClient,
  createStaff,
  createTestContext,
  url,
  waitForLockWaiter,
  type TestContext,
  type TestUser,
} from './harness';
import { RequestStatus, UserRole } from '../src/generated/prisma/enums';
import { isManualTransition } from '../src/modules/requests/status-machine';

const ALL = Object.values(RequestStatus);

describe.skipIf(!DATABASE_AVAILABLE)('смена статуса администратором (интеграция)', () => {
  let context: TestContext;
  let client: TestUser;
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
    client = await createClient(context);
    admin = await createStaff(context, UserRole.ADMIN);
    estimator = await createStaff(context, UserRole.ESTIMATOR);
  });

  const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.accessToken}` });

  async function newRequest(): Promise<string> {
    const response = await context
      .http()
      .post(url('/requests'))
      .set(auth(client))
      .send({ address: ADDRESS })
      .expect(201);
    return response.body.id as string;
  }

  async function setStatus(requestId: string, status: string): Promise<void> {
    await context.db.query(`UPDATE "requests" SET "status" = $2 WHERE "id" = $1`, [
      requestId,
      status,
    ]);
  }

  async function addQuote(requestId: string): Promise<void> {
    await context.db.query(
      `INSERT INTO "quotes" ("id","request_id","file_key","total_amount","is_current","created_at")
       VALUES (gen_random_uuid(), $1::uuid, 'quotes/' || $1::text || '/' || gen_random_uuid() || '.pdf', 1000000, TRUE, now())`,
      [requestId],
    );
  }

  function change(user: TestUser, requestId: string, body: Record<string, unknown>) {
    return context
      .http()
      .patch(url(`/admin/requests/${requestId}/status`))
      .set(auth(user))
      .send(body);
  }

  async function lastLog(requestId: string) {
    const { rows } = await context.db.query<{
      from_status: string | null;
      to_status: string;
      is_manual: boolean;
      comment: string | null;
      actor_id: string | null;
    }>(
      `SELECT "from_status","to_status","is_manual","comment","actor_id" FROM "status_log"
        WHERE "request_id" = $1 ORDER BY "created_at" DESC LIMIT 1`,
      [requestId],
    );
    return rows[0];
  }

  async function auditRows(action?: string) {
    const { rows } = await context.db.query<{
      action: string;
      actor_id: string;
      actor_role: string;
      target_id: string;
      target_number: number;
      details: Record<string, unknown>;
    }>(
      `SELECT "action","actor_id","actor_role","target_id","target_number","details"
         FROM "admin_actions" ${action ? 'WHERE "action" = $1' : ''} ORDER BY "created_at"`,
      action ? [action] : [],
    );
    return rows;
  }

  it('ADMIN переводит из любого статуса в любой другой: все 30 пар (К-П3.1)', async () => {
    const requestId = await newRequest();
    await addQuote(requestId);

    const failures: string[] = [];
    let done = 0;
    for (const from of ALL) {
      for (const to of ALL) {
        await setStatus(requestId, from);
        const response = await change(admin, requestId, { to, comment: 'по телефону' });
        if (from === to) {
          // Тот же статус: 409 и у админа (К-П3.3).
          if (response.status !== 409) failures.push(`${from}->${to}: ${response.status}`);
          continue;
        }
        if (response.status !== 200) {
          failures.push(`${from}->${to}: ${response.status} ${response.body?.error?.code}`);
          continue;
        }
        done += 1;
        expect(response.body.status).toBe(to);
        const log = await lastLog(requestId);
        expect(log).toMatchObject({
          from_status: from,
          to_status: to,
          actor_id: admin.id,
          is_manual: isManualTransition(from, to),
        });
      }
    }
    expect(failures).toEqual([]);
    expect(done).toBe(30);
  });

  it('сметчик по-прежнему ходит только по графу и не ставит ACCEPTED/REJECTED (К-П3.2)', async () => {
    const requestId = await newRequest();
    await addQuote(requestId);
    await setStatus(requestId, 'QUOTE_READY');
    expect((await change(estimator, requestId, { to: 'ACCEPTED', comment: 'x' })).status).toBe(403);
    await setStatus(requestId, 'NEW');
    expect((await change(estimator, requestId, { to: 'QUOTE_READY' })).status).toBe(409);
    await setStatus(requestId, 'ACCEPTED');
    expect((await change(estimator, requestId, { to: 'IN_PROGRESS', comment: 'x' })).status).toBe(
      409,
    );
    expect((await change(estimator, requestId, { to: 'ACCEPTED', comment: 'x' })).status).toBe(409);
  });

  it('комментарий обязателен для ACCEPTED, REJECTED и выхода из них; для обычного перехода нет', async () => {
    const requestId = await newRequest();
    await addQuote(requestId);

    for (const to of ['ACCEPTED', 'REJECTED', 'NEEDS_INFO']) {
      await setStatus(requestId, 'IN_PROGRESS');
      const response = await change(admin, requestId, { to, comment: '   ' }).expect(422);
      expect(response.body.error.code).toBe('COMMENT_REQUIRED');
    }
    for (const from of ['ACCEPTED', 'REJECTED']) {
      await setStatus(requestId, from);
      const response = await change(admin, requestId, { to: 'IN_PROGRESS' }).expect(422);
      expect(response.body.error.code).toBe('COMMENT_REQUIRED');
    }
    await setStatus(requestId, 'NEW');
    await change(admin, requestId, { to: 'QUOTE_READY' }).expect(200);
    expect(await lastLog(requestId)).toMatchObject({ is_manual: true, comment: null });
  });

  it('QUOTE_READY без сметы: 409 QUOTE_REQUIRED и у админа (К-П3.4)', async () => {
    const requestId = await newRequest();
    const response = await change(admin, requestId, { to: 'QUOTE_READY' }).expect(409);
    expect(response.body.error.code).toBe('QUOTE_REQUIRED');
  });

  it('ручное ACCEPTED не создаёт решение клиента; клиент решить уже не может (К-П3.5)', async () => {
    const requestId = await newRequest();
    await change(admin, requestId, { to: 'ACCEPTED', comment: 'по телефону' }).expect(200);

    const { rows } = await context.db.query('SELECT 1 FROM "decisions" WHERE "request_id" = $1', [
      requestId,
    ]);
    expect(rows).toHaveLength(0);

    const decision = await context
      .http()
      .post(url(`/requests/${requestId}/decision`))
      .set(auth(client))
      .send({ result: 'ACCEPTED' })
      .expect(409);
    expect(decision.body.error.code).toBe('DECISION_ALREADY_MADE');

    const audit = await auditRows('REQUEST_STATUS_MANUAL');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_id: admin.id,
      actor_role: 'ADMIN',
      target_id: requestId,
      details: { from: 'NEW', to: 'ACCEPTED', comment: 'по телефону' },
    });
    expect(audit[0]!.details).not.toHaveProperty('decision');
  });

  it('выход из ACCEPTED снимает решение клиента, его текст в журнале действий, клиент решает заново (К-П3.6)', async () => {
    const requestId = await newRequest();
    await addQuote(requestId);
    await setStatus(requestId, 'QUOTE_READY');
    await context
      .http()
      .post(url(`/requests/${requestId}/decision`))
      .set(auth(client))
      .send({ result: 'REJECTED', reason: 'OTHER', comment: 'дорого для меня' })
      .expect(201);

    await change(admin, requestId, { to: 'QUOTE_READY', comment: 'клиент передумал' }).expect(200);

    const { rows } = await context.db.query('SELECT 1 FROM "decisions" WHERE "request_id" = $1', [
      requestId,
    ]);
    expect(rows).toHaveLength(0);
    // В журнал статусов (его видит клиент) уходит только комментарий админа.
    expect(await lastLog(requestId)).toMatchObject({
      from_status: 'REJECTED',
      to_status: 'QUOTE_READY',
      comment: 'клиент передумал',
      is_manual: true,
    });
    const audit = await auditRows('REQUEST_STATUS_MANUAL');
    expect(audit[0]!.details).toMatchObject({
      from: 'REJECTED',
      to: 'QUOTE_READY',
      comment: 'клиент передумал',
      decision: { result: 'REJECTED', reason: 'OTHER', comment: 'дорого для меня' },
    });

    const view = await context
      .http()
      .get(url(`/requests/${requestId}`))
      .set(auth(client))
      .expect(200);
    expect(view.body.decision).toBeNull();

    await context
      .http()
      .post(url(`/requests/${requestId}/decision`))
      .set(auth(client))
      .send({ result: 'ACCEPTED' })
      .expect(201);
  });

  it('гонка: статус сменился между чтением и записью: 409, в журнал ничего (К-П3.7)', async () => {
    const requestId = await newRequest();
    const logBefore = (await context.db.query('SELECT 1 FROM "status_log"')).rowCount;

    // Держим строку заявки, пока запрос админа не прочитал NEW и не встал
    // на запись; затем «второй админ» переводит заявку и отпускает строку.
    await context.db.query('BEGIN');
    await context.db.query('SELECT 1 FROM "requests" WHERE "id" = $1 FOR UPDATE', [requestId]);
    const pending = change(admin, requestId, {
      to: 'NEEDS_INFO',
      comment: 'Нужен план',
    }).then((response) => response);
    try {
      await waitForLockWaiter(context.db);
      await context.db.query(`UPDATE "requests" SET "status" = 'IN_PROGRESS' WHERE "id" = $1`, [
        requestId,
      ]);
    } finally {
      await context.db.query('COMMIT');
    }
    const response = await pending;

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INVALID_STATUS_TRANSITION');
    const { rows } = await context.db.query<{ status: string }>(
      'SELECT "status" FROM "requests" WHERE "id" = $1',
      [requestId],
    );
    expect(rows[0]!.status).toBe('IN_PROGRESS');
    expect((await context.db.query('SELECT 1 FROM "status_log"')).rowCount).toBe(logBefore);
    expect(context.mail.lastTo(client.email)?.type).not.toBe('REQUEST_NEEDS_INFO');
  });

  it('гонка решения клиента с админом: проигравший получает 409, а не затирает переход', async () => {
    for (const [admins, code] of [
      ['NEEDS_INFO', 'INVALID_STATUS_TRANSITION'],
      ['REJECTED', 'DECISION_ALREADY_MADE'],
    ] as const) {
      const requestId = await newRequest();
      await addQuote(requestId);
      await setStatus(requestId, 'QUOTE_READY');

      await context.db.query('BEGIN');
      await context.db.query('SELECT 1 FROM "requests" WHERE "id" = $1 FOR UPDATE', [requestId]);
      const pending = context
        .http()
        .post(url(`/requests/${requestId}/decision`))
        .set(auth(client))
        .send({ result: 'ACCEPTED' })
        .then((response) => response);
      try {
        await waitForLockWaiter(context.db);
        await setStatus(requestId, admins);
      } finally {
        await context.db.query('COMMIT');
      }
      const response = await pending;
      expect(response.status, admins).toBe(409);
      expect(response.body.error.code, admins).toBe(code);
      const { rows } = await context.db.query('SELECT 1 FROM "decisions" WHERE "request_id" = $1', [
        requestId,
      ]);
      expect(rows, admins).toHaveLength(0);
    }
  });

  it('журнал в карточке: ФИО автора и «вручную»; клиенту автор не показывается (К-П3.8)', async () => {
    const requestId = await newRequest();
    await change(admin, requestId, { to: 'IN_PROGRESS' }).expect(200);
    await change(admin, requestId, { to: 'ACCEPTED', comment: 'по телефону' }).expect(200);

    const card = await context
      .http()
      .get(url(`/admin/requests/${requestId}`))
      .set(auth(estimator))
      .expect(200);
    const names = await context.db.query<{ id: string; full_name: string }>(
      'SELECT "id","full_name" FROM "users" WHERE "id" = ANY($1)',
      [[client.id, admin.id]],
    );
    const nameOf = new Map(names.rows.map((row) => [row.id, row.full_name]));
    expect(card.body.statusLog).toEqual([
      expect.objectContaining({ toStatus: 'NEW', actorName: nameOf.get(client.id), manual: false }),
      expect.objectContaining({
        toStatus: 'IN_PROGRESS',
        actorName: nameOf.get(admin.id),
        manual: false,
      }),
      expect.objectContaining({
        toStatus: 'ACCEPTED',
        actorName: nameOf.get(admin.id),
        manual: true,
      }),
    ]);

    const own = await context
      .http()
      .get(url(`/requests/${requestId}`))
      .set(auth(client))
      .expect(200);
    expect(own.body.statusLog).toHaveLength(3);
    for (const entry of own.body.statusLog) expect(entry.actorName).toBeNull();
    expect(own.body.statusLog[2].manual).toBe(true);
  });

  it('письма при ручной смене как сегодня: NEEDS_INFO и QUOTE_READY, ручное ACCEPTED молча (К-П3.10)', async () => {
    const requestId = await newRequest();
    await addQuote(requestId);
    context.mail.clear();

    await change(admin, requestId, { to: 'ACCEPTED', comment: 'по телефону' }).expect(200);
    expect(context.mail.all()).toEqual([]);

    await change(admin, requestId, { to: 'NEEDS_INFO', comment: 'Уточните метраж' }).expect(200);
    expect(context.mail.lastTo(client.email)).toMatchObject({ type: 'REQUEST_NEEDS_INFO' });
    expect(context.mail.lastTo(client.email)?.text).toContain('Уточните метраж');

    await change(admin, requestId, { to: 'REJECTED', comment: 'отказ по телефону' }).expect(200);
    await change(admin, requestId, { to: 'QUOTE_READY', comment: 'вернули' }).expect(200);
    expect(context.mail.lastTo(client.email)).toMatchObject({ type: 'QUOTE_READY' });
    expect(context.mail.all().map((message) => message.type)).toEqual([
      'REQUEST_NEEDS_INFO',
      'QUOTE_READY',
    ]);
  });

  it('REJECTED закрывает обсуждение и для админа, выход из него открывает (К-П3.11)', async () => {
    const requestId = await newRequest();
    await change(admin, requestId, { to: 'REJECTED', comment: 'спам' }).expect(200);
    const closed = await context
      .http()
      .post(url(`/requests/${requestId}/comments`))
      .set(auth(admin))
      .send({ text: 'Здравствуйте' })
      .expect(409);
    expect(closed.body.error.code).toBe('DISCUSSION_CLOSED');

    await change(admin, requestId, { to: 'IN_PROGRESS', comment: 'ошибка' }).expect(200);
    await context
      .http()
      .post(url(`/requests/${requestId}/comments`))
      .set(auth(admin))
      .send({ text: 'Здравствуйте' })
      .expect(201);
  });

  it('смена статуса архивной заявки не трогает признак архива (К-П3.12, К-П2.9)', async () => {
    const requestId = await newRequest();
    await context
      .http()
      .post(url('/admin/requests/bulk/archive'))
      .set(auth(admin))
      .send({ ids: [requestId] })
      .expect(200);
    const before = await context.db.query<{ archived_at: Date; archived_by_id: string }>(
      'SELECT "archived_at","archived_by_id" FROM "requests" WHERE "id" = $1',
      [requestId],
    );
    await change(admin, requestId, { to: 'IN_PROGRESS' }).expect(200);
    const after = await context.db.query(
      'SELECT "archived_at","archived_by_id" FROM "requests" WHERE "id" = $1',
      [requestId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(before.rows[0]!.archived_by_id).toBe(admin.id);
  });

  it('смена статуса не затирает комментарий клиента к заявке; комментарий перехода в журнале и в письме', async () => {
    const response = await context
      .http()
      .post(url('/requests'))
      .set(auth(client))
      .send({ address: ADDRESS, comment: 'Ремонт после затопления' })
      .expect(201);
    const requestId = response.body.id as string;
    context.mail.clear();

    await change(estimator, requestId, { to: 'NEEDS_INFO', comment: 'Пришлите план БТИ' }).expect(
      200,
    );
    await change(admin, requestId, { to: 'ACCEPTED', comment: 'по телефону' }).expect(200);

    const { rows } = await context.db.query<{ comment: string | null }>(
      'SELECT "comment" FROM "requests" WHERE "id" = $1',
      [requestId],
    );
    expect(rows[0]!.comment).toBe('Ремонт после затопления');

    const own = await context
      .http()
      .get(url(`/requests/${requestId}`))
      .set(auth(client))
      .expect(200);
    expect(own.body.comment).toBe('Ремонт после затопления');
    expect(own.body.statusLog.map((entry: { comment: string | null }) => entry.comment)).toEqual([
      null,
      'Пришлите план БТИ',
      'по телефону',
    ]);

    const letter = context.mail.lastTo(client.email);
    expect(letter?.type).toBe('REQUEST_NEEDS_INFO');
    expect(letter?.text).toContain('Пришлите план БТИ');
    expect(letter?.text).not.toContain('Ремонт после затопления');
  });
});
