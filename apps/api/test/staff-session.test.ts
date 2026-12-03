import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger, type LoggerService } from '@nestjs/common';
import {
  DATABASE_AVAILABLE,
  activateStaff,
  createClient,
  createStaff,
  createStaffViaApi,
  createSuperAdmin,
  createTestContext,
  extractTemporaryPassword,
  listRoutes,
  routerSignatures,
  url,
  type TestContext,
  type TestUser,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';
import { AUTH_PUBLIC_SERVICE, type AuthPublicService } from '../src/modules/auth/public';

const MISSING = '00000000-0000-4000-8000-000000000000';
const auth = (user: { accessToken: string }) => ({ Authorization: `Bearer ${user.accessToken}` });

/**
 * Перехват всего, что приложение пишет в лог Nest, включая debug канала
 * писем в памяти. Ставится через Logger.overrideLogger: так же Nest
 * подменяет логгер приложения.
 */
class CapturingLogger implements LoggerService {
  readonly lines: string[] = [];
  private write(level: string, message: unknown, rest: unknown[]): void {
    this.lines.push(`${level} ${[message, ...rest].map(stringify).join(' ')}`);
  }
  log(message: unknown, ...rest: unknown[]) {
    this.write('log', message, rest);
  }
  error(message: unknown, ...rest: unknown[]) {
    this.write('error', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]) {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]) {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]) {
    this.write('verbose', message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]) {
    this.write('fatal', message, rest);
  }
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.message} ${value.stack ?? ''}`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

describe.skipIf(!DATABASE_AVAILABLE)('сессия сотрудника сверяется с базой (Р-5, К-Е.12)', () => {
  let context: TestContext;
  let logger: CapturingLogger;

  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });
  beforeEach(async () => {
    await context.reset();
    logger = new CapturingLogger();
    Logger.overrideLogger(logger);
  });
  afterEach(() => {
    Logger.overrideLogger(false);
    vi.restoreAllMocks();
  });

  it('удалённый SQL-ом сотрудник получает 401 на первом же запросе', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    await context.http().get(url('/admin/requests')).set(auth(admin)).expect(200);
    await context.db.query(`UPDATE "users" SET "deleted_at" = now() WHERE "id" = $1`, [admin.id]);
    const response = await context.http().get(url('/admin/requests')).set(auth(admin)).expect(401);
    expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
    // Кабинетные эндпоинты тоже: проверка не зависит от прав маршрута.
    await context.http().get(url('/requests/me')).set(auth(admin)).expect(401);
    expect(logger.lines.join('\n')).toContain(
      `event=staff_session_rejected user=${admin.id} reason=deleted`,
    );
  });

  it('строки нет в базе: 401', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    await context.db.query(`DELETE FROM "users" WHERE "id" = $1`, [admin.id]);
    await context.http().get(url('/admin/requests')).set(auth(admin)).expect(401);
  });

  it('понижённый SQL-ом ADMIN в ESTIMATOR получает 401 сразу, после входа работает сметчиком', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    await context.db.query(`UPDATE "users" SET "role" = 'ESTIMATOR' WHERE "id" = $1`, [admin.id]);
    await context.http().get(url('/admin/requests')).set(auth(admin)).expect(401);
    expect(logger.lines.join('\n')).toContain(
      `event=staff_session_rejected user=${admin.id} reason=role_changed`,
    );
    const again = await context
      .http()
      .post(url('/auth/login'))
      .send({ email: admin.email, password: admin.password })
      .expect(200);
    await context.http().get(url('/admin/requests')).set(auth(again.body)).expect(200);
    await context
      .http()
      .post(url('/admin/requests/bulk/preview'))
      .set(auth(again.body))
      .send({})
      .expect(403);
  });

  it('понижённый до клиента теряет и кабинет: 401', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    await context.db.query(`UPDATE "users" SET "role" = 'CLIENT' WHERE "id" = $1`, [admin.id]);
    await context.http().get(url('/requests/me')).set(auth(admin)).expect(401);
  });

  it('повышенный ESTIMATOR в ADMIN работает со старыми правами до нового токена', async () => {
    const estimator = await createStaff(context, UserRole.ESTIMATOR);
    await context.db.query(`UPDATE "users" SET "role" = 'ADMIN' WHERE "id" = $1`, [estimator.id]);
    await context.http().get(url('/admin/requests')).set(auth(estimator)).expect(200);
    await context.http().get(url('/admin/users')).set(auth(estimator)).expect(403);
  });

  it('назначение владельца SQL-ом из раздела 6.2 не рвёт его сессию (повышение ADMIN в SUPER_ADMIN)', async () => {
    const owner = await createStaff(context, UserRole.ADMIN);
    const result = await context.db.query(
      `UPDATE "users" SET "role" = 'SUPER_ADMIN'
        WHERE "email" = lower($1)
          AND "role" = 'ADMIN'
          AND "deleted_at" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "users" WHERE "role" = 'SUPER_ADMIN')
          AND (SELECT count(*) FROM "users" WHERE "role" = 'ADMIN' AND "deleted_at" IS NULL) = 1
        RETURNING "id", "email", "role"`,
      [owner.email],
    );
    expect(result.rows).toEqual([{ id: owner.id, email: owner.email, role: 'SUPER_ADMIN' }]);
    // Старый токен ADMIN: очередь открыта, ставок пока нет (до повторного входа).
    await context.http().get(url('/admin/requests')).set(auth(owner)).expect(200);
    await context.http().get(url('/admin/staff')).set(auth(owner)).expect(403);
    const again = await context
      .http()
      .post(url('/auth/login'))
      .send({ email: owner.email, password: owner.password })
      .expect(200);
    expect(again.body.user.role).toBe('SUPER_ADMIN');
    expect(again.body.user.permissions).toHaveLength(24);
    await context.http().get(url('/admin/staff')).set(auth(again.body)).expect(200);
  });

  it('запрос клиента в базу за сессией не ходит (ноль вызовов getSessionState)', async () => {
    const client = await createClient(context);
    const service = context.app.get<AuthPublicService>(AUTH_PUBLIC_SERVICE);
    const spy = vi.spyOn(service, 'getSessionState');
    await context.http().get(url('/requests/me')).set(auth(client)).expect(200);
    await context.http().get(url('/auth/me')).set(auth(client)).expect(200);
    expect(spy).not.toHaveBeenCalled();

    const admin = await createStaff(context, UserRole.ADMIN);
    spy.mockClear();
    await context.http().get(url('/admin/requests')).set(auth(admin)).expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('публичный эндпоинт с токеном удалённого работает анонимно', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    await context.db.query(`UPDATE "users" SET "deleted_at" = now() WHERE "id" = $1`, [admin.id]);
    const response = await context
      .http()
      .post(url('/pricing/estimate'))
      .set(auth(admin))
      .send({
        areaSqm: 80,
        objectType: 'APARTMENT',
        workScope: 'TURNKEY',
        finishPackage: 'STANDARD',
        condition: 'NEW_BUILDING',
        ceilingHeight: 'UP_TO_3M',
      })
      .expect(201);
    const { rows } = await context.db.query(
      'SELECT "user_id" FROM "quick_estimates" WHERE "id" = $1',
      [response.body.id],
    );
    expect(rows).toEqual([{ user_id: null }]);
  });
});

describe.skipIf(!DATABASE_AVAILABLE)(
  'до смены временного пароля закрыто всё, кроме двух (Р-4, К-Б.7)',
  () => {
    let context: TestContext;
    let owner: TestUser;

    beforeAll(async () => {
      context = await createTestContext();
    });
    afterAll(async () => {
      await context.close();
    });
    beforeEach(async () => {
      await context.reset();
      owner = await createSuperAdmin(context);
    });

    it('список маршрутов снят с приложения и совпадает с роутером Express', () => {
      const fromMetadata = listRoutes(context)
        .map((route) => `${route.method} ${route.path}`)
        .sort();
      expect(fromMetadata).toEqual(routerSignatures(context).sort());
      expect(fromMetadata.length).toBeGreaterThan(40);
    });

    it('декоратор допуска стоит ровно на GET /auth/me и POST /auth/change-password', () => {
      const allowed = listRoutes(context)
        .filter((route) => route.allowPendingPasswordChange)
        .map((route) => `${route.method} ${route.path}`)
        .sort();
      expect(allowed).toEqual(['GET /api/v1/auth/me', 'POST /api/v1/auth/change-password']);
    });

    it('токен с флагом: каждый непубличный маршрут 403 PASSWORD_CHANGE_REQUIRED, me и смена пароля открыты', async () => {
      const created = await createStaffViaApi(context, owner);
      const signedIn = await context
        .http()
        .post(url('/auth/login'))
        .send({ email: created.email, password: created.temporaryPassword })
        .expect(200);
      expect(signedIn.body.user.mustChangePassword).toBe(true);
      const token = signedIn.body.accessToken as string;

      const routes = listRoutes(context).filter((route) => !route.isPublic);
      const mismatches: string[] = [];
      for (const route of routes) {
        const path = route.path.replace(/:[A-Za-z]+/g, MISSING);
        const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        const agent = context.http();
        const response = await agent[method](path).set('Authorization', `Bearer ${token}`).send({});
        const blocked =
          response.status === 403 && response.body.error?.code === 'PASSWORD_CHANGE_REQUIRED';
        if (route.allowPendingPasswordChange === blocked) {
          mismatches.push(
            `${route.method} ${route.path}: ${response.status} ${response.body.error?.code}`,
          );
        }
      }
      expect(mismatches).toEqual([]);
      expect(routes.length).toBeGreaterThan(30);

      // Открытые два: me отвечает с флагом, смена пароля разбирает тело.
      const me = await context
        .http()
        .get(url('/auth/me'))
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(me.body).toMatchObject({ mustChangePassword: true, role: 'ADMIN' });
      expect(me.body.tempPasswordExpiresAt).toEqual(expect.any(String));
    });

    it('публичное с флагом работает как у посетителя: расчёт не привязывается к сотруднику', async () => {
      const created = await createStaffViaApi(context, owner);
      const signedIn = await context
        .http()
        .post(url('/auth/login'))
        .send({ email: created.email, password: created.temporaryPassword })
        .expect(200);
      const response = await context
        .http()
        .post(url('/pricing/estimate'))
        .set('Authorization', `Bearer ${signedIn.body.accessToken as string}`)
        .send({
          areaSqm: 80,
          objectType: 'APARTMENT',
          workScope: 'TURNKEY',
          finishPackage: 'STANDARD',
          condition: 'NEW_BUILDING',
          ceilingHeight: 'UP_TO_3M',
        })
        .expect(201);
      const { rows } = await context.db.query(
        'SELECT "user_id" FROM "quick_estimates" WHERE "id" = $1',
        [response.body.id],
      );
      expect(rows).toEqual([{ user_id: null }]);
    });

    it('после смены пароля тот же человек работает: блок снят сразу', async () => {
      const created = await createStaffViaApi(context, owner);
      const staff = await activateStaff(context, created);
      await context.http().get(url('/admin/requests')).set(auth(staff)).expect(200);
      const me = await context.http().get(url('/auth/me')).set(auth(staff)).expect(200);
      expect(me.body).toMatchObject({ mustChangePassword: false, tempPasswordExpiresAt: null });
    });
  },
);

/**
 * К-Б.2: пароль попадает ровно в одно место, письмо самому сотруднику.
 * Весь сценарий «создание, вход, смена, перегенерация, смена, отказ почты»
 * идёт под перехватом лога; каждый выданный пароль берётся из письма в
 * памяти и ищется в логе, в телах всех ответов и в журнале действий.
 */
describe.skipIf(!DATABASE_AVAILABLE)('временный пароль нигде, кроме письма (К-Б.2)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    Logger.overrideLogger(false);
    await context.close();
  });

  it('ни в логе, ни в ответах API, ни в журнале действий', async () => {
    await context.reset();
    const logger = new CapturingLogger();
    Logger.overrideLogger(logger);
    const consoleLines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map(stringify).join(' '));
      });
    }

    const bodies: string[] = [];
    const remember = <T extends { body: unknown; text?: string }>(response: T): T => {
      bodies.push(JSON.stringify(response.body ?? null), response.text ?? '');
      return response;
    };

    try {
      const owner = await createSuperAdmin(context);
      const created = await createStaffViaApi(context, owner, { email: 'leak@example.com' });
      bodies.push(JSON.stringify(created.body));
      const first = created.temporaryPassword;

      remember(await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200));
      remember(
        await context
          .http()
          .get(url(`/admin/staff/${created.id}`))
          .set(auth(owner))
          .expect(200),
      );
      const signedIn = remember(
        await context
          .http()
          .post(url('/auth/login'))
          .send({ email: created.email, password: first })
          .expect(200),
      );
      remember(
        await context.http().get(url('/admin/requests')).set(auth(signedIn.body)).expect(403),
      );
      remember(
        await context
          .http()
          .post(url('/auth/change-password'))
          .set(auth(signedIn.body))
          .send({ currentPassword: 'wrong-pass1', newPassword: 'MyOwnPassw0rd' })
          .expect(422),
      );
      remember(
        await context
          .http()
          .post(url('/auth/change-password'))
          .set(auth(signedIn.body))
          .send({ currentPassword: first, newPassword: first })
          .expect(422),
      );
      remember(
        await context
          .http()
          .post(url('/auth/change-password'))
          .set(auth(signedIn.body))
          .send({ currentPassword: first, newPassword: 'MyOwnPassw0rd' })
          .expect(200),
      );

      remember(
        await context
          .http()
          .post(url(`/admin/staff/${created.id}/temporary-password`))
          .set(auth(owner))
          .expect(200),
      );
      const second = extractTemporaryPassword(context, created.email);
      remember(
        await context
          .http()
          .post(url('/auth/login'))
          .send({ email: created.email, password: first })
          .expect(401),
      );

      context.mail.failDelivery('Resend: rate limit exceeded (тест)');
      remember(
        await context
          .http()
          .post(url(`/admin/staff/${created.id}/temporary-password`))
          .set(auth(owner))
          .expect(200),
      );
      context.mail.deliverNormally();
      remember(
        await context
          .http()
          .post(url(`/admin/staff/${created.id}/temporary-password`))
          .set(auth(owner))
          .expect(200),
      );
      const third = extractTemporaryPassword(context, created.email);
      const login = remember(
        await context
          .http()
          .post(url('/auth/login'))
          .send({ email: created.email, password: third })
          .expect(200),
      );
      remember(
        await context
          .http()
          .post(url('/auth/change-password'))
          .set(auth(login.body))
          .send({ currentPassword: third, newPassword: 'MyOwnPassw0rd2' })
          .expect(200),
      );

      const passwords = [first, second, third];
      expect(new Set(passwords).size).toBe(3);
      const log = [...logger.lines, ...consoleLines].join('\n');
      const { rows: audit } = await context.db.query('SELECT * FROM "admin_actions"');
      const auditText = JSON.stringify(audit);
      for (const password of passwords) {
        expect(log).not.toContain(password);
        for (const body of bodies) expect(body).not.toContain(password);
        expect(auditText).not.toContain(password);
      }

      // Лог при этом не пуст: события есть, и текст отказа провайдера в нём дословно.
      expect(log).toContain(`event=staff_created staff=${created.id}`);
      expect(log).toContain(`event=staff_password_reset staff=${created.id}`);
      expect(log).toContain(`event=staff_password_changed user=${created.id}`);
      expect(log).toContain(
        `event=staff_temp_password_email_failed staff=${created.id} error=memory-email: Resend: rate limit exceeded (тест)`,
      );
      // Письма в памяти логируются без тела.
      expect(log).toContain('[текст скрыт: временный пароль]');
    } finally {
      Logger.overrideLogger(false);
      vi.restoreAllMocks();
    }
  });
});
