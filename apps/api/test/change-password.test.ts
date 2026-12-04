import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Logger, type LoggerService } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import {
  DATABASE_AVAILABLE,
  OWN_STAFF_PASSWORD,
  createClient,
  createStaffViaApi,
  createSuperAdmin,
  createTestContext,
  extractResetToken,
  refreshCookie,
  url,
  waitForLockWaiter,
  type CreatedStaff,
  type TestContext,
  type TestUser,
} from './harness';

/**
 * Временный пароль и обязательная смена (план Р-4; К-Б.5-К-Б.11):
 * вход с флагом, истёкший срок, POST /auth/change-password, восстановление
 * по почте снимает флаг.
 */

const auth = (user: { accessToken: string }) => ({ Authorization: `Bearer ${user.accessToken}` });

class LineLogger implements LoggerService {
  readonly lines: string[] = [];
  log(message: unknown) {
    this.lines.push(String(message));
  }
  error(message: unknown) {
    this.lines.push(String(message));
  }
  warn(message: unknown) {
    this.lines.push(String(message));
  }
  debug(message: unknown) {
    this.lines.push(String(message));
  }
  verbose(message: unknown) {
    this.lines.push(String(message));
  }
}

describe.skipIf(!DATABASE_AVAILABLE)('временный пароль и смена пароля (интеграция)', () => {
  let context: TestContext;
  let owner: TestUser;
  let created: CreatedStaff;
  let logger: LineLogger;

  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });
  beforeEach(async () => {
    await context.reset();
    logger = new LineLogger();
    Logger.overrideLogger(logger);
    owner = await createSuperAdmin(context);
    created = await createStaffViaApi(context, owner);
  });
  afterEach(() => {
    Logger.overrideLogger(false);
  });

  const login = (email: string, password: string) =>
    context.http().post(url('/auth/login')).send({ email, password });
  const change = (token: string, body: Record<string, unknown>) =>
    context
      .http()
      .post(url('/auth/change-password'))
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  async function expire(): Promise<void> {
    await context.db.query(
      `UPDATE "users" SET "temp_password_expires_at" = now() - interval '1 minute' WHERE "id" = $1`,
      [created.id],
    );
  }

  it('вход временным паролем: mustChangePassword в ответе входа и в /auth/me (К-Б.6)', async () => {
    const response = await login(created.email, created.temporaryPassword).expect(200);
    expect(response.body.user).toMatchObject({ mustChangePassword: true, role: 'ADMIN' });
    expect(response.body.user.permissions).toHaveLength(16);
    const me = await context.http().get(url('/auth/me')).set(auth(response.body)).expect(200);
    expect(me.body).toMatchObject({ mustChangePassword: true, role: 'ADMIN' });
    expect(new Date(me.body.tempPasswordExpiresAt as string).getTime()).toBeGreaterThan(Date.now());
    expect(me.body).not.toHaveProperty('deleted');

    // У клиента и владельца флага нет.
    const client = await createClient(context);
    const clientMe = await context.http().get(url('/auth/me')).set(auth(client)).expect(200);
    expect(clientMe.body).toMatchObject({ mustChangePassword: false, tempPasswordExpiresAt: null });
    const ownerLogin = await login(owner.email, owner.password).expect(200);
    expect(ownerLogin.body.user.mustChangePassword).toBe(false);
  });

  it('истёкший временный пароль: вход 403 без cookie, смена 403, refresh 401 (К-Б.5)', async () => {
    const before = await login(created.email, created.temporaryPassword).expect(200);
    await expire();

    const response = await login(created.email, created.temporaryPassword).expect(403);
    expect(response.body.error.code).toBe('TEMP_PASSWORD_EXPIRED');
    expect(response.body.accessToken).toBeUndefined();
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(logger.lines).toContain(`event=temp_password_expired_login user=${created.id}`);

    // Неверный пароль после срока всё так же 401: срок не выдаёт аккаунт.
    await login(created.email, 'WrongPass123').expect(401);

    const changing = await change(before.body.accessToken as string, {
      currentPassword: created.temporaryPassword,
      newPassword: OWN_STAFF_PASSWORD,
    }).expect(403);
    expect(changing.body.error.code).toBe('TEMP_PASSWORD_EXPIRED');

    const refresh = await context
      .http()
      .post(url('/auth/refresh'))
      .set('Cookie', refreshCookie(before))
      .expect(401);
    expect(refresh.body.error.code).toBe('REFRESH_INVALID');
  });

  it('четыре ошибки смены: тело, неверный текущий, равный текущему, без текущего (К-Б.8)', async () => {
    const token = (await login(created.email, created.temporaryPassword).expect(200)).body
      .accessToken as string;

    const weak = await change(token, {
      currentPassword: created.temporaryPassword,
      newPassword: 'short',
    }).expect(422);
    expect(weak.body.error.code).toBe('VALIDATION_FAILED');
    expect(weak.body.error.details[0].field).toBe('newPassword');

    const cyrillic = await change(token, {
      currentPassword: created.temporaryPassword,
      newPassword: 'Пароль123',
    }).expect(422);
    expect(cyrillic.body.error.code).toBe('VALIDATION_FAILED');

    const wrong = await change(token, {
      currentPassword: 'NotThePass1',
      newPassword: OWN_STAFF_PASSWORD,
    }).expect(422);
    expect(wrong.body.error).toMatchObject({
      code: 'CURRENT_PASSWORD_WRONG',
      details: [{ field: 'currentPassword', code: 'WRONG' }],
    });

    const same = await change(token, {
      currentPassword: created.temporaryPassword,
      newPassword: created.temporaryPassword,
    }).expect(422);
    expect(same.body.error).toMatchObject({
      code: 'PASSWORD_SAME_AS_CURRENT',
      details: [{ field: 'newPassword', code: 'SAME' }],
    });

    // Текущий пароль обязателен и при обязательной смене (решение ведущего).
    const missing = await change(token, { newPassword: OWN_STAFF_PASSWORD }).expect(422);
    expect(missing.body.error.details[0].field).toBe('currentPassword');

    const { rows } = await context.db.query<{ must_change_password: boolean }>(
      'SELECT "must_change_password" FROM "users" WHERE "id" = $1',
      [created.id],
    );
    expect(rows[0]!.must_change_password).toBe(true);
  });

  it('успех: флаг снят, прежние сессии мертвы, новая пара работает, временный не входит (К-Б.9, К-Б.11)', async () => {
    const first = await login(created.email, created.temporaryPassword).expect(200);
    const second = await login(created.email, created.temporaryPassword).expect(200);

    const response = await change(first.body.accessToken as string, {
      currentPassword: created.temporaryPassword,
      newPassword: OWN_STAFF_PASSWORD,
    }).expect(200);

    // Ответ той же формы, что у входа, cookie refresh выставлен.
    expect(Object.keys(response.body).sort()).toEqual(['accessToken', 'user']);
    expect(response.body.user).toMatchObject({
      id: created.id,
      role: 'ADMIN',
      mustChangePassword: false,
      emailVerified: true,
    });
    const cookie = refreshCookie(response);

    const { rows } = await context.db.query(
      `SELECT "must_change_password","temp_password_expires_at","temp_password_email_sent"
         FROM "users" WHERE "id" = $1`,
      [created.id],
    );
    expect(rows[0]).toEqual({
      must_change_password: false,
      temp_password_expires_at: null,
      temp_password_email_sent: null,
    });

    // Новая пара работает сразу, без повторного входа.
    await context.http().get(url('/admin/requests')).set(auth(response.body)).expect(200);
    await context.http().post(url('/auth/refresh')).set('Cookie', cookie).expect(200);
    // Обе прежние сессии отозваны.
    for (const old of [first, second]) {
      await context.http().post(url('/auth/refresh')).set('Cookie', refreshCookie(old)).expect(401);
    }
    // Новая цепочка: семейство refresh-токенов новое.
    const { rows: families } = await context.db.query<{ family_id: string }>(
      'SELECT DISTINCT "family_id" FROM "refresh_tokens" WHERE "user_id" = $1',
      [created.id],
    );
    expect(families).toHaveLength(3);

    await login(created.email, created.temporaryPassword).expect(401);
    await login(created.email, OWN_STAFF_PASSWORD).expect(200);
    expect(logger.lines).toContain(`event=staff_password_changed user=${created.id}`);
  });

  it('гонка с перегенерацией: хеш сменился после проверки текущего пароля, смена 422, новый пароль на месте (К-В.4)', async () => {
    const session = await login(created.email, created.temporaryPassword).expect(200);
    const regenerated = await bcrypt.hash('Regenerated1', 4);

    // Держим строку сотрудника, пока смена пароля не сверила текущий пароль
    // со старым хешем и не встала на запись под FOR UPDATE; тогда «владелец»
    // выпускает новый временный пароль, и строка отпускается.
    await context.db.query('BEGIN');
    await context.db.query('SELECT 1 FROM "users" WHERE "id" = $1 FOR UPDATE', [created.id]);
    const pending = change(session.body.accessToken as string, {
      currentPassword: created.temporaryPassword,
      newPassword: OWN_STAFF_PASSWORD,
    }).then((response) => response);
    try {
      await waitForLockWaiter(context.db, '%password_hash%FOR UPDATE%');
      await context.db.query(`UPDATE "users" SET "password_hash" = $2 WHERE "id" = $1`, [
        created.id,
        regenerated,
      ]);
    } finally {
      await context.db.query('COMMIT');
    }
    const response = await pending;

    expect(response.status).toBe(422);
    expect(response.body.error).toMatchObject({
      code: 'CURRENT_PASSWORD_WRONG',
      details: [{ field: 'currentPassword', code: 'WRONG' }],
    });
    expect(response.headers['set-cookie']).toBeUndefined();
    const { rows } = await context.db.query<{
      password_hash: string;
      must_change_password: boolean;
    }>('SELECT "password_hash","must_change_password" FROM "users" WHERE "id" = $1', [created.id]);
    expect(rows[0]).toEqual({ password_hash: regenerated, must_change_password: true });
    // Сессии транзакция смены не отозвала: она откатилась до записи.
    const { rows: revoked } = await context.db.query(
      `SELECT 1 FROM "refresh_tokens" WHERE "user_id" = $1 AND "revoked_at" IS NOT NULL`,
      [created.id],
    );
    expect(revoked).toHaveLength(0);
    await login(created.email, OWN_STAFF_PASSWORD).expect(401);
    await login(created.email, 'Regenerated1').expect(200);
    expect(logger.lines).not.toContain(`event=staff_password_changed user=${created.id}`);
  });

  it('клиент тоже меняет пароль; в логе password_changed', async () => {
    const client = await createClient(context);
    const response = await change(client.accessToken, {
      currentPassword: client.password,
      newPassword: 'NewClient1pass',
    }).expect(200);
    expect(response.body.user).toMatchObject({ role: 'CLIENT', mustChangePassword: false });
    expect(logger.lines).toContain(`event=password_changed user=${client.id}`);
    await login(client.email, 'NewClient1pass').expect(200);
  });

  it('восстановление по почте снимает флаг, срок и исход письма (К-Б.10)', async () => {
    await context
      .http()
      .post(url('/auth/forgot-password'))
      .send({ email: created.email })
      .expect(202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const token = extractResetToken(context, created.email);
    await context
      .http()
      .post(url('/auth/reset-password'))
      .send({ token, password: 'Restored123' })
      .expect(200);

    const { rows } = await context.db.query(
      `SELECT "must_change_password","temp_password_expires_at","temp_password_email_sent"
         FROM "users" WHERE "id" = $1`,
      [created.id],
    );
    expect(rows[0]).toEqual({
      must_change_password: false,
      temp_password_expires_at: null,
      temp_password_email_sent: null,
    });
    const signedIn = await login(created.email, 'Restored123').expect(200);
    expect(signedIn.body.user.mustChangePassword).toBe(false);
    await context.http().get(url('/admin/requests')).set(auth(signedIn.body)).expect(200);
  });

  it('восстановление работает и после истечения временного пароля', async () => {
    await expire();
    await context
      .http()
      .post(url('/auth/forgot-password'))
      .send({ email: created.email })
      .expect(202);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const token = extractResetToken(context, created.email);
    await context
      .http()
      .post(url('/auth/reset-password'))
      .send({ token, password: 'Restored123' })
      .expect(200);
    await login(created.email, 'Restored123').expect(200);
  });
});
