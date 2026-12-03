import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import {
  ADDRESS,
  DATABASE_AVAILABLE,
  createClient,
  createEstimate,
  createStaff,
  createTestContext,
  uploadFile,
  url,
  waitForLockWaiter,
  type TestContext,
  type TestUser,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';
import { RequestsRepository } from '../src/modules/requests/requests.repository';

/**
 * Архив, возврат, удаление заявок и предпросмотр выбора
 * (docs/requirements/2026-12-admin-archive-delete-plan.md, Р-2, Р-4, Р-7, §3).
 */
describe.skipIf(!DATABASE_AVAILABLE)('архив и удаление заявок (интеграция)', () => {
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.accessToken}` });

  async function newRequest(
    user: TestUser = client,
    body: Record<string, unknown> = {},
  ): Promise<{ id: string; number: number }> {
    const response = await context
      .http()
      .post(url('/requests'))
      .set(auth(user))
      .send({ address: ADDRESS, ...body })
      .expect(201);
    return { id: response.body.id as string, number: response.body.number as number };
  }

  /**
   * Заявки пачкой прямо в БД: антидубль API пускает три в час. Дата
   * создания старше часа, чтобы пачка не занимала окно антидубля.
   */
  async function insertRequests(count: number, status = 'NEW', archived = false): Promise<void> {
    await context.db.query(
      `INSERT INTO "requests" ("id","user_id","status","address","needs_manual","created_at","updated_at","archived_at")
       SELECT gen_random_uuid(), $1, $2::"RequestStatus", 'Yerevan', FALSE,
              now() - interval '2 hours' - (g || ' seconds')::interval, now(),
              CASE WHEN $4 THEN now() ELSE NULL END
         FROM generate_series(1, $3) AS g`,
      [client.id, status, count, archived],
    );
  }

  function bulk(action: string, body: unknown, user: TestUser = admin) {
    return context
      .http()
      .post(url(`/admin/requests/bulk/${action}`))
      .set(auth(user))
      .send(body as object);
  }

  async function rowOf(id: string) {
    const { rows } = await context.db.query<{
      status: string;
      archived_at: Date | null;
      archived_by_id: string | null;
      updated_at: Date;
    }>(
      'SELECT "status","archived_at","archived_by_id","updated_at" FROM "requests" WHERE "id" = $1',
      [id],
    );
    return rows[0];
  }

  async function audit(action?: string) {
    const { rows } = await context.db.query<{
      action: string;
      actor_id: string | null;
      actor_role: string;
      target_type: string;
      target_id: string;
      target_number: number | null;
      operation_id: string;
      operation_size: number;
      details: Record<string, unknown>;
    }>(
      `SELECT * FROM "admin_actions" ${action ? 'WHERE "action" = $1' : ''} ORDER BY "created_at"`,
      action ? [action] : [],
    );
    return rows;
  }

  function uploadQuote(requestId: string, user: TestUser = admin) {
    return context
      .http()
      .post(url(`/admin/requests/${requestId}/quote`))
      .set(auth(user))
      .field('totalAmount', '5000000')
      .attach('file', Buffer.from('%PDF-1.4 smeta'), {
        filename: 'smeta.pdf',
        contentType: 'application/pdf',
      });
  }

  /** Файл, загруженный сразу в существующую заявку (ключ под префиксом заявки). */
  async function uploadIntoRequest(requestId: string): Promise<string> {
    const response = await context
      .http()
      .post(url('/files/upload-url'))
      .set(auth(client))
      .send({ requestId, kind: 'DESIGN', originalName: 'design.png', mime: 'image/png', size: 10 })
      .expect(201);
    const fileId = response.body.fileId as string;
    const { rows } = await context.db.query<{ storage_key: string }>(
      'SELECT "storage_key" FROM "files" WHERE "id" = $1',
      [fileId],
    );
    context.storage.completeUpload(rows[0]!.storage_key, Buffer.alloc(10, 1), 'image/png');
    await context
      .http()
      .post(url(`/files/${fileId}/confirm`))
      .set(auth(client))
      .expect(200);
    return fileId;
  }

  // ---------------------------------------------------------------- очередь

  describe('вкладки очереди', () => {
    it('без параметра только активные; ?archived=true только архив; числа вкладок (К-П2.2, К-П2.3)', async () => {
      const a = await newRequest();
      const b = await newRequest();
      await bulk('archive', { ids: [b.id] }).expect(200);

      const active = await context.http().get(url('/admin/requests')).set(auth(admin)).expect(200);
      expect(active.body.items.map((item: { id: string }) => item.id)).toEqual([a.id]);
      expect(active.body.total).toBe(1);
      expect(active.body.counts).toEqual({ active: 1, archive: 1 });
      expect(active.body.items[0]).toMatchObject({ archivedAt: null, archivedBy: null });

      const archive = await context
        .http()
        .get(url('/admin/requests?archived=true'))
        .set(auth(admin))
        .expect(200);
      expect(archive.body.items.map((item: { id: string }) => item.id)).toEqual([b.id]);
      const names = await context.db.query<{ full_name: string }>(
        'SELECT "full_name" FROM "users" WHERE "id" = $1',
        [admin.id],
      );
      expect(archive.body.items[0].archivedBy).toEqual({
        id: admin.id,
        fullName: names.rows[0]!.full_name,
      });
      expect(typeof archive.body.items[0].archivedAt).toBe('string');

      const card = await context
        .http()
        .get(url(`/admin/requests/${b.id}`))
        .set(auth(admin))
        .expect(200);
      expect(card.body.archivedBy).toEqual(archive.body.items[0].archivedBy);
      expect(card.body.archivedAt).toBe(archive.body.items[0].archivedAt);
      expect(card.body).not.toHaveProperty('archivedById');
    });

    it('сметчик архива не видит: counts.archive = null, ?archived=true даёт 403', async () => {
      const a = await newRequest();
      await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);
      const queue = await context
        .http()
        .get(url('/admin/requests'))
        .set(auth(estimator))
        .expect(200);
      expect(queue.body.counts).toEqual({ active: 1, archive: null });
      expect(queue.body.items.map((item: { id: string }) => item.id)).not.toContain(a.id);
      await context
        .http()
        .get(url('/admin/requests?archived=true'))
        .set(auth(estimator))
        .expect(403);
    });

    it('при равной дате создания порядок решает номер: страницы не пересекаются (К-П2.37)', async () => {
      await insertRequests(5);
      await context.db.query(`UPDATE "requests" SET "created_at" = '2026-12-01T10:00:00Z'`);
      const { rows } = await context.db.query<{ number: number }>(
        'SELECT "number" FROM "requests" ORDER BY "number"',
      );
      const numbers = rows.map((row) => row.number);

      const page = async (n: number, sort: string) =>
        (
          await context
            .http()
            .get(url(`/admin/requests?page=${n}&pageSize=2&sort=${sort}`))
            .set(auth(admin))
            .expect(200)
        ).body.items.map((item: { number: number }) => item.number);

      const desc = [...(await page(1, 'createdAt:desc')), ...(await page(2, 'createdAt:desc'))];
      desc.push(...(await page(3, 'createdAt:desc')));
      expect(desc).toEqual([...numbers].reverse());
      const asc = [...(await page(1, 'createdAt:asc')), ...(await page(2, 'createdAt:asc'))];
      asc.push(...(await page(3, 'createdAt:asc')));
      expect(asc).toEqual(numbers);
    });
  });

  // ------------------------------------------------------------------ архив

  describe('архив и возврат', () => {
    it('архив не меняет у клиента ни байта: кабинет, журнал, updated_at; писем нет (К-П2.1, К-П2.19, К-П2.20)', async () => {
      const a = await newRequest();
      await newRequest();
      await context
        .http()
        .patch(url(`/admin/requests/${a.id}/status`))
        .set(auth(admin))
        .send({ to: 'IN_PROGRESS' })
        .expect(200);

      const cabinetBefore = await context
        .http()
        .get(url('/requests/me'))
        .set(auth(client))
        .expect(200);
      const cardBefore = await context
        .http()
        .get(url(`/requests/${a.id}`))
        .set(auth(client))
        .expect(200);
      const logBefore = await context.db.query('SELECT * FROM "status_log" ORDER BY "id"');
      const rowBefore = await rowOf(a.id);
      context.mail.clear();

      const report = await bulk('archive', { ids: [a.id] }).expect(200);
      expect(report.body).toEqual({
        action: 'ARCHIVE',
        done: 1,
        skipped: 0,
        failed: 0,
        items: [{ id: a.id, number: a.number, result: 'DONE', code: null, filesNotDeleted: 0 }],
      });

      const cabinetAfter = await context
        .http()
        .get(url('/requests/me'))
        .set(auth(client))
        .expect(200);
      expect(JSON.stringify(cabinetAfter.body)).toBe(JSON.stringify(cabinetBefore.body));
      const cardAfter = await context
        .http()
        .get(url(`/requests/${a.id}`))
        .set(auth(client))
        .expect(200);
      expect(JSON.stringify(cardAfter.body)).toBe(JSON.stringify(cardBefore.body));
      expect(cardAfter.body).not.toHaveProperty('archivedAt');

      const after = await rowOf(a.id);
      expect(after!.updated_at).toEqual(rowBefore!.updated_at);
      expect(after!.status).toBe('IN_PROGRESS');
      expect(after!.archived_by_id).toBe(admin.id);
      expect((await context.db.query('SELECT * FROM "status_log" ORDER BY "id"')).rows).toEqual(
        logBefore.rows,
      );
      expect(context.mail.all()).toEqual([]);

      const rows = await audit('REQUEST_ARCHIVE');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: admin.id,
        actor_role: 'ADMIN',
        target_type: 'REQUEST',
        target_id: a.id,
        target_number: a.number,
        operation_size: 1,
        details: { status: 'IN_PROGRESS' },
      });
    });

    it('повтор архивации и возврат активной: «пропущена», не ошибка (К-П2.33)', async () => {
      const a = await newRequest();
      const b = await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);

      const again = await bulk('archive', { ids: [a.id, b.id] }).expect(200);
      expect(again.body).toMatchObject({ done: 1, skipped: 1, failed: 0 });
      expect(again.body.items[0]).toMatchObject({
        id: a.id,
        number: a.number,
        result: 'SKIPPED',
        code: 'ALREADY_ARCHIVED',
      });
      expect(again.body.items[1]).toMatchObject({ id: b.id, result: 'DONE' });

      const restore = await bulk('restore', { ids: [a.id, b.id] }).expect(200);
      expect(restore.body.items).toEqual([
        { id: a.id, number: a.number, result: 'DONE', code: null, filesNotDeleted: 0 },
        { id: b.id, number: b.number, result: 'DONE', code: null, filesNotDeleted: 0 },
      ]);
      const twice = await bulk('restore', { ids: [a.id] }).expect(200);
      expect(twice.body.items[0]).toMatchObject({ result: 'SKIPPED', code: 'NOT_ARCHIVED' });

      expect(await audit('REQUEST_ARCHIVE')).toHaveLength(2);
      expect(await audit('REQUEST_RESTORE')).toHaveLength(2);
    });

    it('возврат: статус и updated_at прежние, заявка снова в «Активных» (К-П2.6)', async () => {
      const a = await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);
      const archived = await rowOf(a.id);
      await bulk('restore', { ids: [a.id] }).expect(200);
      const restored = await rowOf(a.id);
      expect(restored).toMatchObject({ status: 'NEW', archived_at: null, archived_by_id: null });
      expect(restored!.updated_at).toEqual(archived!.updated_at);
    });

    it('сметчику архивная заявка не существует: 404 везде (К-П2.22)', async () => {
      const a = await newRequest();
      await uploadQuote(a.id).expect(201);
      await bulk('archive', { ids: [a.id] }).expect(200);

      const as = estimator;
      await context
        .http()
        .get(url(`/admin/requests/${a.id}`))
        .set(auth(as))
        .expect(404);
      await context
        .http()
        .patch(url(`/admin/requests/${a.id}/status`))
        .set(auth(as))
        .send({ to: 'NEEDS_INFO', comment: 'x' })
        .expect(404);
      const upload = await uploadQuote(a.id, as);
      expect(upload.status).toBe(404);
      await context
        .http()
        .get(url(`/admin/requests/${a.id}/quote/download-url`))
        .set(auth(as))
        .expect(404);
      await context
        .http()
        .get(url(`/requests/${a.id}`))
        .set(auth(as))
        .expect(404);
      await context
        .http()
        .post(url(`/requests/${a.id}/comments`))
        .set(auth(as))
        .send({ text: 'Здравствуйте' })
        .expect(404);
      for (const action of ['archive', 'restore', 'delete', 'preview']) {
        const response = await bulk(action, { ids: [a.id] }, as);
        expect(response.status, action).toBe(403);
      }
      // Клиент свою архивную заявку видит как раньше.
      await context
        .http()
        .get(url(`/requests/${a.id}`))
        .set(auth(client))
        .expect(200);
      // Админ видит и может работать с архивной (К-П2.9).
      await context
        .http()
        .post(url(`/requests/${a.id}/comments`))
        .set(auth(admin))
        .send({ text: 'Смета готова' })
        .expect(201);
      expect((await rowOf(a.id))!.archived_at).not.toBeNull();
    });

    it('сообщение клиента в архивную заявку возвращает её в «Активные», письмо менеджеру уходит (К-П2.21)', async () => {
      const a = await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);
      context.mail.clear();

      await context
        .http()
        .post(url(`/requests/${a.id}/comments`))
        .set(auth(client))
        .send({ text: 'Когда будет смета?' })
        .expect(201);

      expect((await rowOf(a.id))!.archived_at).toBeNull();
      expect(context.mail.lastTo('manager@renovateam.am')).toMatchObject({
        type: 'REQUEST_COMMENT',
      });
      const restore = await audit('REQUEST_RESTORE');
      expect(restore).toHaveLength(1);
      expect(restore[0]).toMatchObject({
        actor_id: client.id,
        actor_role: 'CLIENT',
        target_id: a.id,
        details: { reason: 'CLIENT_MESSAGE' },
      });
    });

    it('решение клиента в архивной заявке тоже возвращает её в «Активные» (ответ заказчика, план §7)', async () => {
      const a = await newRequest();
      await uploadQuote(a.id).expect(201);
      await bulk('archive', { ids: [a.id] }).expect(200);

      await context
        .http()
        .post(url(`/requests/${a.id}/decision`))
        .set(auth(client))
        .send({ result: 'ACCEPTED' })
        .expect(201);

      expect(await rowOf(a.id)).toMatchObject({ status: 'ACCEPTED', archived_at: null });
      const restore = await audit('REQUEST_RESTORE');
      expect(restore).toHaveLength(1);
      expect(restore[0]!.details).toMatchObject({ reason: 'CLIENT_DECISION' });
    });

    it('сообщение сотрудника архив не снимает (К-П2.9)', async () => {
      const a = await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);
      await context
        .http()
        .post(url(`/requests/${a.id}/comments`))
        .set(auth(admin))
        .send({ text: 'Внутренняя пометка клиенту' })
        .expect(201);
      expect((await rowOf(a.id))!.archived_at).not.toBeNull();
      expect(await audit('REQUEST_RESTORE')).toHaveLength(0);
    });

    it('«все по фильтру»: только своя вкладка и фильтр, порядок отчёта как в списке', async () => {
      const a = await newRequest();
      const b = await newRequest();
      const c = await newRequest();
      await context
        .http()
        .patch(url(`/admin/requests/${b.id}/status`))
        .set(auth(admin))
        .send({ to: 'IN_PROGRESS' })
        .expect(200);

      const report = await bulk('archive', {
        filter: { archived: false, status: 'NEW' },
        expectedTotal: 2,
      }).expect(200);
      expect(report.body.items.map((item: { id: string }) => item.id)).toEqual([c.id, a.id]);
      expect((await rowOf(b.id))!.archived_at).toBeNull();
      const rows = await audit('REQUEST_ARCHIVE');
      expect(rows.map((row) => row.operation_size)).toEqual([2, 2]);
      expect(new Set(rows.map((row) => row.operation_id)).size).toBe(1);
    });

    it('фильтр по телефону: только заявки клиентов с этим номером', async () => {
      const other = await createClient(context, { phone: '+37455000002' });
      await newRequest();
      const theirs = await newRequest(other);
      const preview = await bulk('preview', {
        filter: { archived: false, phone: '+37455000002' },
      }).expect(200);
      expect(preview.body.total).toBe(1);
      const report = await bulk('archive', {
        filter: { archived: false, phone: '+37455000002' },
        expectedTotal: 1,
      }).expect(200);
      expect(report.body.items.map((item: { id: string }) => item.id)).toEqual([theirs.id]);
    });
  });

  // -------------------------------------------------------------- удаление

  describe('удаление навсегда', () => {
    it('стирает заявку и всё её из шести таблиц и из хранилища; остальное цело (К-П2.11, К-П2.12, К-П2.14)', async () => {
      const estimateId = await createEstimate(context);
      // Файл заявки: загружен черновиком (ключ под userId) и привязан при отправке.
      const draftAttached = await uploadFile(context, client);
      const target = await newRequest(client, {
        quickEstimateId: estimateId,
        fileIds: [draftAttached],
      });
      // Вложение переписки и файл, загруженный прямо в заявку.
      const discussionFile = await uploadFile(context, client, { name: 'photo.pdf' });
      await context
        .http()
        .post(url(`/requests/${target.id}/comments`))
        .set(auth(client))
        .send({ text: 'Вот фото', fileIds: [discussionFile] })
        .expect(201);
      await uploadIntoRequest(target.id);
      // Две версии сметы и решение клиента.
      await uploadQuote(target.id).expect(201);
      await uploadQuote(target.id).expect(201);
      await context
        .http()
        .post(url(`/requests/${target.id}/decision`))
        .set(auth(client))
        .send({ result: 'ACCEPTED' })
        .expect(201);

      // То, что удалять нельзя: другая заявка, черновик, расчёт, учётная запись.
      const otherFile = await uploadFile(context, client, { name: 'other.pdf' });
      const other = await newRequest(client, { fileIds: [otherFile] });
      const draft = await uploadFile(context, client, { name: 'draft.pdf' });

      const keys = await context.db.query<{ storage_key: string; request_id: string | null }>(
        'SELECT "storage_key","request_id" FROM "files"',
      );
      const quoteKeys = (
        await context.db.query<{ file_key: string }>(
          'SELECT "file_key" FROM "quotes" WHERE "request_id" = $1',
          [target.id],
        )
      ).rows.map((row) => row.file_key);
      const targetKeys = [
        ...keys.rows.filter((row) => row.request_id === target.id).map((row) => row.storage_key),
        ...quoteKeys,
      ];
      expect(targetKeys).toHaveLength(5);
      expect(targetKeys.some((key) => key.startsWith(`requests/${client.id}/`))).toBe(true);
      for (const key of targetKeys) expect(context.storage.has(key)).toBe(true);
      const keptKeys = keys.rows
        .filter((row) => row.request_id !== target.id)
        .map((row) => row.storage_key);

      const report = await bulk('delete', { ids: [target.id] }).expect(200);
      expect(report.body).toEqual({
        action: 'DELETE',
        done: 1,
        skipped: 0,
        failed: 0,
        items: [
          {
            id: target.id,
            number: target.number,
            result: 'DONE',
            code: null,
            filesNotDeleted: 0,
          },
        ],
      });

      for (const table of ['requests', 'status_log', 'decisions', 'quotes', 'comments', 'files']) {
        const column = table === 'requests' ? 'id' : 'request_id';
        const { rowCount } = await context.db.query(
          `SELECT 1 FROM "${table}" WHERE "${column}" = $1`,
          [target.id],
        );
        expect(rowCount, table).toBe(0);
      }
      expect((await context.db.query('SELECT 1 FROM "comment_files"')).rowCount).toBe(0);
      for (const key of targetKeys) expect(context.storage.has(key), key).toBe(false);
      for (const key of keptKeys) expect(context.storage.has(key), key).toBe(true);

      expect(await rowOf(other.id)).toBeDefined();
      const kept = await context.db.query('SELECT "id" FROM "files" WHERE "id" = ANY($1)', [
        [otherFile, draft],
      ]);
      expect(kept.rowCount).toBe(2);
      const estimate = await context.db.query('SELECT 1 FROM "quick_estimates" WHERE "id" = $1', [
        estimateId,
      ]);
      expect(estimate.rowCount).toBe(1);
      expect(
        (await context.db.query('SELECT 1 FROM "users" WHERE "id" = $1', [client.id])).rowCount,
      ).toBe(1);

      // Карточка: 404 и админу, и клиенту; из кабинета заявка исчезла.
      await context
        .http()
        .get(url(`/admin/requests/${target.id}`))
        .set(auth(admin))
        .expect(404);
      await context
        .http()
        .get(url(`/requests/${target.id}`))
        .set(auth(client))
        .expect(404);
      const cabinet = await context.http().get(url('/requests/me')).set(auth(client)).expect(200);
      expect(cabinet.body.map((item: { id: string }) => item.id)).toEqual([other.id]);

      // Номер не переиспользуется (К-П2.15).
      await context.db.query(`UPDATE "requests" SET "created_at" = now() - interval '2 hours'`);
      const next = await newRequest();
      expect(next.number).toBeGreaterThan(target.number);

      const rows = await audit('REQUEST_DELETE');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_id: admin.id,
        target_id: target.id,
        target_number: target.number,
        details: { status: 'ACCEPTED', hadQuote: true, hadDecision: true, filesNotDeleted: 0 },
      });
      // В журнале нет контактов клиента.
      const text = JSON.stringify(rows[0]);
      expect(text).not.toContain(client.email);
      expect(text).not.toContain('+374');
    });

    it('сбой хранилища на одном ключе: заявка удалена, filesNotDeleted = 1, текст ошибки и ключ в логе (К-П2.13)', async () => {
      const fileId = await uploadFile(context, client);
      const target = await newRequest(client, { fileIds: [fileId] });
      await uploadQuote(target.id).expect(201);
      const { rows } = await context.db.query<{ storage_key: string }>(
        'SELECT "storage_key" FROM "files" WHERE "id" = $1',
        [fileId],
      );
      const failingKey = rows[0]!.storage_key;
      context.storage.failDeleteOf(failingKey, 'R2: AccessDenied (тест)');
      const errors = vi.spyOn(Logger.prototype, 'error');

      const report = await bulk('delete', { ids: [target.id] }).expect(200);
      expect(report.body.items[0]).toMatchObject({ result: 'DONE', filesNotDeleted: 1 });
      expect(await rowOf(target.id)).toBeUndefined();
      expect(context.storage.has(failingKey)).toBe(true);

      const line = errors.mock.calls
        .map((call) => String(call[0]))
        .find((message) => message.includes('event=request_storage_cleanup_failed'));
      expect(line).toBeDefined();
      expect(line).toContain(`request=${target.id}`);
      expect(line).toContain(`number=${target.number}`);
      expect(line).toContain('failed=1');
      expect(line).toContain(failingKey);
      expect(line).toContain('R2: AccessDenied (тест)');
      expect((await audit('REQUEST_DELETE'))[0]!.details).toMatchObject({ filesNotDeleted: 1 });
    });

    it('повторное удаление: «пропущена», а не ошибка (К-П2.33)', async () => {
      const a = await newRequest();
      await bulk('delete', { ids: [a.id] }).expect(200);
      const again = await bulk('delete', { ids: [a.id] }).expect(200);
      expect(again.body).toEqual({
        action: 'DELETE',
        done: 0,
        skipped: 1,
        failed: 0,
        items: [
          { id: a.id, number: null, result: 'SKIPPED', code: 'NOT_FOUND', filesNotDeleted: 0 },
        ],
      });
      expect(await audit('REQUEST_DELETE')).toHaveLength(1);
    });

    it('сбой одной заявки не откатывает остальные: FAILED у неё, DONE у других, ответ 200 (К-П2.30, К-П2.31)', async () => {
      const a = await newRequest();
      const b = await newRequest();
      const c = await newRequest();
      await context.db.query(`
        CREATE OR REPLACE FUNCTION test_fail_delete() RETURNS trigger AS $$
        BEGIN
          IF OLD."id" = '${b.id}' THEN RAISE EXCEPTION 'test: удаление сорвано'; END IF;
          RETURN OLD;
        END $$ LANGUAGE plpgsql;
        CREATE TRIGGER test_fail_delete BEFORE DELETE ON "requests"
          FOR EACH ROW EXECUTE FUNCTION test_fail_delete();`);
      try {
        const report = await bulk('delete', { ids: [a.id, b.id, c.id] }).expect(200);
        expect(report.body).toMatchObject({ done: 2, skipped: 0, failed: 1 });
        expect(report.body.items.map((item: { result: string }) => item.result)).toEqual([
          'DONE',
          'FAILED',
          'DONE',
        ]);
        expect(report.body.items[1]).toMatchObject({ id: b.id, code: 'INTERNAL_ERROR' });
      } finally {
        await context.db.query(
          'DROP TRIGGER IF EXISTS test_fail_delete ON "requests"; DROP FUNCTION IF EXISTS test_fail_delete();',
        );
      }
      expect(await rowOf(a.id)).toBeUndefined();
      expect(await rowOf(b.id)).toBeDefined();
      expect(await rowOf(c.id)).toBeUndefined();
    });

    it('сообщение в заявку, удалённую между проверкой и записью: 404, а не 500', async () => {
      const a = await newRequest();
      await context.db.query('BEGIN');
      await context.db.query('SELECT 1 FROM "requests" WHERE "id" = $1 FOR UPDATE', [a.id]);
      const pending = context
        .http()
        .post(url(`/requests/${a.id}/comments`))
        .set(auth(client))
        .send({ text: 'Есть новости?' })
        .then((response) => response);
      try {
        await waitForLockWaiter(context.db);
        await context.db.query('DELETE FROM "requests" WHERE "id" = $1', [a.id]);
      } finally {
        await context.db.query('COMMIT');
      }
      const response = await pending;
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    });

    it('удаление доступно и на вкладке «Архив» по фильтру', async () => {
      const a = await newRequest();
      const b = await newRequest();
      await bulk('archive', { ids: [a.id] }).expect(200);
      const report = await bulk('delete', {
        filter: { archived: true },
        expectedTotal: 1,
      }).expect(200);
      expect(report.body.items.map((item: { id: string }) => item.id)).toEqual([a.id]);
      expect(await rowOf(b.id)).toBeDefined();
    });
  });

  // --------------------------------------------------- выбор и предпросмотр

  describe('выбор: валидация, сверка числа, предел', () => {
    it('каждая ошибка тела: 422 VALIDATION_FAILED с кодом из контракта, ничего не изменено (К-П2.29)', async () => {
      const a = await newRequest();
      const many = Array.from(
        { length: 101 },
        (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      );
      const cases: Array<[string, unknown, { field: string; code: string }]> = [
        ['delete', {}, { field: 'selection', code: 'REQUIRED' }],
        [
          'delete',
          { ids: [a.id], filter: { archived: false }, expectedTotal: 1 },
          { field: 'selection', code: 'AMBIGUOUS' },
        ],
        ['delete', { ids: [] }, { field: 'ids', code: 'EMPTY' }],
        ['delete', { ids: many }, { field: 'ids', code: 'TOO_MANY' }],
        ['delete', { ids: [a.id, a.id] }, { field: 'ids', code: 'DUPLICATE' }],
        ['delete', { ids: ['not-a-uuid'] }, { field: 'ids', code: 'INVALID' }],
        [
          'delete',
          { filter: {}, expectedTotal: 1 },
          { field: 'filter.archived', code: 'REQUIRED' },
        ],
        [
          'archive',
          { filter: { archived: true }, expectedTotal: 1 },
          { field: 'filter.archived', code: 'INVALID' },
        ],
        [
          'restore',
          { filter: { archived: false }, expectedTotal: 1 },
          { field: 'filter.archived', code: 'INVALID' },
        ],
        ['delete', { filter: { archived: false } }, { field: 'expectedTotal', code: 'REQUIRED' }],
        [
          'delete',
          { filter: { archived: false }, expectedTotal: 0 },
          { field: 'expectedTotal', code: 'INVALID' },
        ],
        [
          'delete',
          { filter: { archived: false }, expectedTotal: 1.5 },
          { field: 'expectedTotal', code: 'INVALID' },
        ],
        [
          'delete',
          { filter: { archived: false, status: 'DONE' }, expectedTotal: 1 },
          { field: 'filter.status', code: 'INVALID' },
        ],
        [
          'delete',
          { filter: { archived: false, phon: '+37411000001' }, expectedTotal: 1 },
          { field: 'filter.phon', code: 'INVALID' },
        ],
      ];
      for (const [action, body, detail] of cases) {
        const response = await bulk(action, body);
        expect(response.status, JSON.stringify(body)).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
        expect(response.body.error.details, JSON.stringify(body)).toContainEqual(detail);
      }
      expect(await rowOf(a.id)).toMatchObject({ archived_at: null });
      expect(await audit()).toEqual([]);
    });

    it('число на сервере другое: 409 SELECTION_CHANGED с новым числом, ничего не изменено (К-П2.26)', async () => {
      await newRequest();
      await newRequest();
      for (const action of ['archive', 'delete']) {
        const response = await bulk(action, {
          filter: { archived: false },
          expectedTotal: 3,
        }).expect(409);
        expect(response.body.error.code).toBe('SELECTION_CHANGED');
        expect(response.body.error.details).toEqual([
          { field: 'total', code: 'MISMATCH', value: 2 },
        ]);
      }
      const { rows } = await context.db.query('SELECT "archived_at" FROM "requests"');
      expect(rows).toEqual([{ archived_at: null }, { archived_at: null }]);
    });

    it('список фиксируется в момент сверки: заявка, появившаяся до чтения списка, даёт 409, а не попадает в операцию (План Р-7)', async () => {
      await newRequest();
      await newRequest();
      const repository = context.app.get(RequestsRepository);
      const original = repository.listScopeIds.bind(repository);
      // Новая заявка появляется ровно между «посчитали» и «прочитали список»:
      // при двух запросах её бы заархивировали, хотя админ видел только две.
      const spy = vi.spyOn(repository, 'listScopeIds').mockImplementation(async (...args) => {
        await insertRequests(1);
        return original(...args);
      });
      const response = await bulk('archive', {
        filter: { archived: false },
        expectedTotal: 2,
      }).expect(409);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(response.body.error.details).toEqual([{ field: 'total', code: 'MISMATCH', value: 3 }]);
      const { rows } = await context.db.query(
        'SELECT 1 FROM "requests" WHERE "archived_at" IS NOT NULL',
      );
      expect(rows).toHaveLength(0);
    });

    it('больше 500 по фильтру: 422 SELECTION_TOO_LARGE, ничего не изменено; предпросмотр отвечает (К-П2.28)', async () => {
      await insertRequests(501);
      const response = await bulk('delete', {
        filter: { archived: false },
        expectedTotal: 501,
      }).expect(422);
      expect(response.body.error.code).toBe('SELECTION_TOO_LARGE');
      expect(response.body.error.details).toEqual([
        { field: 'total', code: 'TOO_LARGE', value: 501 },
        { field: 'limit', code: 'MAX', value: 500 },
      ]);
      expect((await context.db.query('SELECT 1 FROM "requests"')).rowCount).toBe(501);

      const preview = await bulk('preview', { filter: { archived: false } }).expect(200);
      expect(preview.body.total).toBe(501);

      // Ровно 500 проходит.
      await context.db.query(
        'DELETE FROM "requests" WHERE "id" = (SELECT "id" FROM "requests" LIMIT 1)',
      );
      const ok = await bulk('archive', {
        filter: { archived: false },
        expectedTotal: 500,
      }).expect(200);
      expect(ok.body.done).toBe(500);
    });

    it('предпросмотр: разбивка по статусам, заявки со сметой или решением, ничего не меняет (К-П2.16)', async () => {
      await insertRequests(3, 'NEW');
      await insertRequests(12, 'QUOTE_READY');
      await context.db.query(
        `INSERT INTO "quotes" ("id","request_id","file_key","total_amount","is_current","created_at")
         SELECT gen_random_uuid(), "id", 'quotes/' || "id" || '.pdf', 1000, TRUE, now()
           FROM "requests" WHERE "status" = 'QUOTE_READY'`,
      );
      const withDecision = await newRequest();
      await context.db.query(`UPDATE "requests" SET "status" = 'REJECTED' WHERE "id" = $1`, [
        withDecision.id,
      ]);
      await context.db.query(
        `INSERT INTO "decisions" ("id","request_id","result","reason","created_at")
         VALUES (gen_random_uuid(), $1, 'REJECTED', 'TOO_EXPENSIVE', now())`,
        [withDecision.id],
      );
      const before = await context.db.query('SELECT * FROM "requests" ORDER BY "id"');

      const preview = await bulk('preview', { filter: { archived: false } }).expect(200);
      expect(preview.body.total).toBe(16);
      expect(preview.body.byStatus).toEqual({
        NEW: 3,
        IN_PROGRESS: 0,
        NEEDS_INFO: 0,
        QUOTE_READY: 12,
        ACCEPTED: 0,
        REJECTED: 1,
      });
      expect(preview.body.flaggedTotal).toBe(13);
      expect(preview.body.flagged).toHaveLength(10);
      const numbers = preview.body.flagged.map((item: { number: number }) => item.number);
      expect(numbers).toEqual([...numbers].sort((x: number, y: number) => y - x));
      expect(preview.body.flagged[0]).toEqual({
        id: withDecision.id,
        number: withDecision.number,
        status: 'REJECTED',
        hasQuote: false,
        hasDecision: true,
      });
      expect(preview.body.flagged[1]).toMatchObject({ hasQuote: true, hasDecision: false });

      const byIds = await bulk('preview', {
        ids: [withDecision.id, '00000000-0000-4000-8000-000000000000'],
      }).expect(200);
      expect(byIds.body).toMatchObject({ total: 1, flaggedTotal: 1 });

      expect((await context.db.query('SELECT * FROM "requests" ORDER BY "id"')).rows).toEqual(
        before.rows,
      );
      await bulk('preview', { filter: { archived: false } }, estimator).expect(403);
    });
  });
});
