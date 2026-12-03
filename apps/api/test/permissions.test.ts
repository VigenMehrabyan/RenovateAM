import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADDRESS,
  DATABASE_AVAILABLE,
  createClient,
  createStaff,
  createTestContext,
  listRoutes,
  url,
  type TestContext,
  type TestUser,
} from './harness';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { UserRole } from '../src/generated/prisma/enums';
import {
  DEFAULT_ROLE_PERMISSIONS,
  ROLE_PERMISSIONS,
  type Permission,
} from '../src/common/auth/permissions';

/**
 * Матрица «роль против каждого эндпоинта админки» (К-П5.2).
 *
 * Эталон снят на коде ДО перевода проверок с ролей на права: таблица
 * ниже описывает, как было, и после рефакторинга обязана проходить без
 * правок. Для разрешённой роли ожидается тот статус, который отдаёт сам
 * обработчик на нейтральных входных данных (ничего не меняющих), поэтому
 * «пропустил guard» отличается от «отказал guard» по коду ответа.
 *
 * С ролью SUPER_ADMIN (docs/requirements/2026-12-admin-users-plan.md, Р-1)
 * столбцов пять: владелец получает ровно то, что раньше получал ADMIN, а
 * ADMIN равен владельцу везде, кроме ставок и раздела «Сотрудники» (К-З.5).
 */

type Who = 'ANON' | 'CLIENT' | 'ESTIMATOR' | 'ADMIN' | 'SUPER_ADMIN';
const EVERYONE: readonly Who[] = ['ANON', 'CLIENT', 'ESTIMATOR', 'ADMIN', 'SUPER_ADMIN'];

interface Case {
  name: string;
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: (ids: Ids) => string;
  body?: (ids: Ids) => Record<string, unknown>;
  /** Ожидаемый статус для каждой роли. */
  expect: Record<Who, number>;
}

interface Ids {
  requestId: string;
  missingId: string;
}

const MISSING = '00000000-0000-4000-8000-000000000000';

/** Разрешено сотрудникам: аноним 401, клиент 403, сметчик, админ и владелец видят обработчик. */
const staff = (handled: number): Record<Who, number> => ({
  ANON: 401,
  CLIENT: 403,
  ESTIMATOR: handled,
  ADMIN: handled,
  SUPER_ADMIN: handled,
});

/** Администраторы: ADMIN и владелец. Сметчику 403. */
const adminOnly = (handled: number): Record<Who, number> => ({
  ANON: 401,
  CLIENT: 403,
  ESTIMATOR: 403,
  ADMIN: handled,
  SUPER_ADMIN: handled,
});

/** Только владелец: ставки и раздел «Сотрудники» (решение заказчика 7а.1, К-З.2). */
const ownerOnly = (handled: number): Record<Who, number> => ({
  ANON: 401,
  CLIENT: 403,
  ESTIMATOR: 403,
  ADMIN: 403,
  SUPER_ADMIN: handled,
});

export const ADMIN_ENDPOINT_MATRIX: Case[] = [
  { name: 'очередь', method: 'get', path: () => '/admin/requests', expect: staff(200) },
  {
    name: 'карточка',
    method: 'get',
    path: (ids) => `/admin/requests/${ids.requestId}`,
    expect: staff(200),
  },
  {
    // NEW в NEW: ни сметчику, ни админу не разрешено, ничего не меняется.
    name: 'смена статуса',
    method: 'patch',
    path: (ids) => `/admin/requests/${ids.requestId}/status`,
    body: () => ({ to: 'NEW' }),
    expect: staff(409),
  },
  {
    // Без файла и суммы: валидация тела, до хранилища дело не доходит.
    name: 'загрузка сметы',
    method: 'post',
    path: (ids) => `/admin/requests/${ids.requestId}/quote`,
    expect: staff(422),
  },
  {
    name: 'ссылка на смету',
    method: 'get',
    path: (ids) => `/admin/requests/${ids.requestId}/quote/download-url`,
    expect: staff(404),
  },
  {
    name: 'версии ставок',
    method: 'get',
    path: () => '/admin/pricing/rates/versions',
    expect: ownerOnly(200),
  },
  {
    // Тело невалидно: новая версия ставок не создаётся.
    name: 'запись ставок',
    method: 'put',
    path: () => '/admin/pricing/rates',
    body: () => ({ rates: 'not-an-object' }),
    expect: ownerOnly(422),
  },
  { name: 'пользователи', method: 'get', path: () => '/admin/users', expect: adminOnly(200) },
  { name: 'лиды чата', method: 'get', path: () => '/admin/chat/sessions', expect: staff(200) },
  {
    name: 'разговор',
    method: 'get',
    path: (ids) => `/admin/chat/sessions/${ids.missingId}`,
    expect: staff(404),
  },
  {
    name: 'отметка «обработан»',
    method: 'post',
    path: (ids) => `/admin/chat/sessions/${ids.missingId}/handled`,
    expect: staff(404),
  },
];

/**
 * Эндпоинты, появившиеся с каркасом прав: архив, удаление, предпросмотр и
 * вкладка «Архив». Только ADMIN (решение заказчика 7а.9). Пустое тело даёт
 * админу 422 и ничего не меняет; сметчику guard отвечает 403 раньше разбора.
 */
export const NEW_ENDPOINT_MATRIX: Case[] = [
  {
    name: 'вкладка «Архив»',
    method: 'get',
    path: () => '/admin/requests?archived=true',
    expect: adminOnly(200),
  },
  {
    name: 'в архив',
    method: 'post',
    path: () => '/admin/requests/bulk/archive',
    body: () => ({}),
    expect: adminOnly(422),
  },
  {
    name: 'вернуть из архива',
    method: 'post',
    path: () => '/admin/requests/bulk/restore',
    body: () => ({}),
    expect: adminOnly(422),
  },
  {
    name: 'удалить заявки',
    method: 'post',
    path: () => '/admin/requests/bulk/delete',
    body: () => ({}),
    expect: adminOnly(422),
  },
  {
    name: 'предпросмотр заявок',
    method: 'post',
    path: () => '/admin/requests/bulk/preview',
    body: () => ({}),
    expect: adminOnly(422),
  },
  {
    name: 'удалить лиды',
    method: 'post',
    path: () => '/admin/chat/sessions/bulk/delete',
    body: () => ({}),
    expect: adminOnly(422),
  },
  {
    name: 'предпросмотр лидов',
    method: 'post',
    path: () => '/admin/chat/sessions/bulk/preview',
    body: () => ({}),
    expect: adminOnly(422),
  },
];

/**
 * Раздел «Сотрудники»: только владелец (К-А.2). Нейтральные входы: список,
 * пустое тело создания (422) и несуществующий id (404) ничего не меняют.
 */
export const STAFF_ENDPOINT_MATRIX: Case[] = [
  { name: 'сотрудники: список', method: 'get', path: () => '/admin/staff', expect: ownerOnly(200) },
  {
    name: 'сотрудники: карточка',
    method: 'get',
    path: (ids) => `/admin/staff/${ids.missingId}`,
    expect: ownerOnly(404),
  },
  {
    name: 'сотрудники: создание',
    method: 'post',
    path: () => '/admin/staff',
    body: () => ({}),
    expect: ownerOnly(422),
  },
  {
    name: 'сотрудники: правка',
    method: 'patch',
    path: (ids) => `/admin/staff/${ids.missingId}`,
    body: () => ({ fullName: 'Анна' }),
    expect: ownerOnly(404),
  },
  {
    name: 'сотрудники: роль',
    method: 'patch',
    path: (ids) => `/admin/staff/${ids.missingId}/role`,
    body: () => ({ role: 'ADMIN' }),
    expect: ownerOnly(404),
  },
  {
    name: 'сотрудники: новый пароль',
    method: 'post',
    path: (ids) => `/admin/staff/${ids.missingId}/temporary-password`,
    expect: ownerOnly(404),
  },
  {
    name: 'сотрудники: удаление',
    method: 'delete',
    path: (ids) => `/admin/staff/${ids.missingId}`,
    expect: ownerOnly(404),
  },
];

/** Эндпоинты, где ADMIN отличается от владельца: 2 ставок и 7 раздела «Сотрудники». */
const OWNER_ONLY_ENDPOINTS = [
  'версии ставок',
  'запись ставок',
  ...STAFF_ENDPOINT_MATRIX.map((endpoint) => endpoint.name),
];

async function runMatrix(
  context: TestContext,
  matrix: Case[],
  users: Record<Exclude<Who, 'ANON'>, TestUser>,
  ids: Ids,
): Promise<string[]> {
  const mismatches: string[] = [];
  for (const endpoint of matrix) {
    for (const who of EVERYONE) {
      let call = context.http()[endpoint.method](url(endpoint.path(ids)));
      if (who !== 'ANON') call = call.set('Authorization', `Bearer ${users[who].accessToken}`);
      const response = endpoint.body ? await call.send(endpoint.body(ids)) : await call;
      const expected = endpoint.expect[who];
      const code = response.body?.error?.code as string | undefined;
      if (response.status !== expected) {
        mismatches.push(
          `${endpoint.name} ${who}: ожидали ${expected}, получили ${response.status} ${code}`,
        );
      } else if (expected === 401 && code !== 'INVALID_CREDENTIALS') {
        mismatches.push(`${endpoint.name} ${who}: 401 с кодом ${code}`);
      } else if (expected === 403 && code !== 'FORBIDDEN') {
        mismatches.push(`${endpoint.name} ${who}: 403 с кодом ${code}`);
      }
    }
  }
  return mismatches;
}

describe.skipIf(!DATABASE_AVAILABLE)('права: матрица ролей и эндпоинтов админки', () => {
  let context: TestContext;
  let users: Record<Exclude<Who, 'ANON'>, TestUser>;
  let ids: Ids;

  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });
  beforeEach(async () => {
    await context.reset();
    users = {
      CLIENT: await createClient(context),
      ESTIMATOR: await createStaff(context, UserRole.ESTIMATOR),
      ADMIN: await createStaff(context, UserRole.ADMIN),
      SUPER_ADMIN: await createStaff(context, UserRole.SUPER_ADMIN),
    };
    const created = await context
      .http()
      .post(url('/requests'))
      .set('Authorization', `Bearer ${users.CLIENT.accessToken}`)
      .send({ address: ADDRESS })
      .expect(201);
    ids = { requestId: created.body.id as string, missingId: MISSING };
  });

  it('раздел «Сотрудники»: только владелец, ADMIN, сметчик и клиент 403, аноним 401 (К-А.2)', async () => {
    expect(await runMatrix(context, STAFF_ENDPOINT_MATRIX, users, ids)).toEqual([]);
    // Ни один вызов матрицы никого не создал, не изменил и не удалил.
    const { rows } = await context.db.query(
      `SELECT count(*)::int AS n FROM "users" WHERE "role" <> 'CLIENT' AND "deleted_at" IS NULL`,
    );
    expect(rows[0]).toEqual({ n: 3 });
  });

  it('ADMIN равен владельцу на каждом эндпоинте админки, кроме ставок и сотрудников (К-З.5)', () => {
    const all = [...ADMIN_ENDPOINT_MATRIX, ...NEW_ENDPOINT_MATRIX, ...STAFF_ENDPOINT_MATRIX];
    const differs = all
      .filter((endpoint) => endpoint.expect.ADMIN !== endpoint.expect.SUPER_ADMIN)
      .map((endpoint) => endpoint.name);
    expect(differs.sort()).toEqual([...OWNER_ONLY_ENDPOINTS].sort());
    expect(differs).toHaveLength(9);
  });

  it('матрица покрывает каждый маршрут /admin: новый эндпоинт без строки делает тест красным', () => {
    // Маршрут матрицы в виде «МЕТОД /admin/...» с параметрами вместо id.
    const all = [...ADMIN_ENDPOINT_MATRIX, ...NEW_ENDPOINT_MATRIX, ...STAFF_ENDPOINT_MATRIX];
    const covered = new Set(
      all.map((endpoint) => {
        const path = endpoint.path({ requestId: ':id', missingId: ':id' }).split('?')[0]!;
        return `${endpoint.method.toUpperCase()} /api/v1${path}`;
      }),
    );
    const adminRoutes = listRoutes(context)
      .filter((route) => route.path.startsWith('/api/v1/admin'))
      .map((route) => `${route.method} ${route.path.replace(/:[A-Za-z]+/g, ':id')}`);
    expect(adminRoutes.length).toBeGreaterThan(20);
    expect(adminRoutes.filter((route) => !covered.has(route))).toEqual([]);
    // Каждый маршрут админки закрыт правом: снятый @RequirePermissions виден здесь.
    const unguarded = listRoutes(context).filter(
      (route) =>
        route.path.startsWith('/api/v1/admin') && !route.permissions.includes('admin.access'),
    );
    expect(unguarded).toEqual([]);
  });

  it('новые эндпоинты: только ADMIN и владелец, сметчик и клиент 403, аноним 401', async () => {
    expect(await runMatrix(context, NEW_ENDPOINT_MATRIX, users, ids)).toEqual([]);
    // Ни один вызов матрицы ничего не изменил.
    const { rows } = await context.db.query('SELECT "archived_at" FROM "requests"');
    expect(rows).toEqual([{ archived_at: null }]);
  });

  it('GET /auth/me и вход отдают права по роли из токена', async () => {
    for (const who of ['CLIENT', 'ESTIMATOR', 'ADMIN', 'SUPER_ADMIN'] as const) {
      const me = await context
        .http()
        .get(url('/auth/me'))
        .set('Authorization', `Bearer ${users[who].accessToken}`)
        .expect(200);
      expect([...me.body.permissions].sort(), who).toEqual(
        [...DEFAULT_ROLE_PERMISSIONS[who]].sort(),
      );

      const login = await context
        .http()
        .post(url('/auth/login'))
        .send({ email: users[who].email, password: users[who].password })
        .expect(200);
      expect([...login.body.user.permissions].sort(), who).toEqual(
        [...DEFAULT_ROLE_PERMISSIONS[who]].sort(),
      );
    }
  });

  it('права берутся из роли токена: повышенный в БД сметчик до обновления токена остаётся сметчиком', async () => {
    await context.db.query(`UPDATE "users" SET "role" = 'ADMIN' WHERE "id" = $1`, [
      users.ESTIMATOR.id,
    ]);
    await context
      .http()
      .get(url('/admin/users'))
      .set('Authorization', `Bearer ${users.ESTIMATOR.accessToken}`)
      .expect(403);
  });

  it('каждая роль получает ожидаемый ответ на каждом эндпоинте', async () => {
    const mismatches: string[] = [];
    for (const endpoint of ADMIN_ENDPOINT_MATRIX) {
      for (const who of EVERYONE) {
        let call = context.http()[endpoint.method](url(endpoint.path(ids)));
        if (who !== 'ANON') call = call.set('Authorization', `Bearer ${users[who].accessToken}`);
        const response = endpoint.body ? await call.send(endpoint.body(ids)) : await call;
        const expected = endpoint.expect[who];
        if (response.status !== expected) {
          mismatches.push(
            `${endpoint.name} ${who}: ожидали ${expected}, получили ${response.status} ${JSON.stringify(response.body?.error?.code)}`,
          );
        }
        // Отказ guard отличается кодом: 401 без токена, 403 FORBIDDEN без права.
        if (expected === 401) expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
        if (expected === 403) expect(response.body.error.code).toBe('FORBIDDEN');
      }
    }
    expect(mismatches).toEqual([]);
  });
});

/**
 * К-П5.6: новая роль работает без правок контроллеров и сервисов, только
 * строкой таблицы. Таблица подменяется провайдером, токен подписывается
 * фиктивной ролью; ходим только в читающие эндпоинты (в БД роль enum, и
 * писать фиктивной ролью незачем).
 */
describe.skipIf(!DATABASE_AVAILABLE)('права: фиктивная роль из таблицы', () => {
  const TEST_ROLE_PERMISSIONS: Permission[] = ['admin.access', 'requests.read_all'];
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({
      overrides: [
        {
          token: ROLE_PERMISSIONS,
          value: { ...DEFAULT_ROLE_PERMISSIONS, TEST_ROLE: TEST_ROLE_PERMISSIONS },
        },
      ],
    });
  });
  afterAll(async () => {
    await context.close();
  });

  it('роль TEST_ROLE видит очередь и карточку, но не ставки, пользователей и лиды', async () => {
    await context.reset();
    const client = await createClient(context);
    const holder = await createStaff(context, UserRole.ESTIMATOR);
    const created = await context
      .http()
      .post(url('/requests'))
      .set('Authorization', `Bearer ${client.accessToken}`)
      .send({ address: ADDRESS })
      .expect(201);

    const token = context.app
      .get(JwtService)
      .sign(
        { sub: holder.id, role: 'TEST_ROLE', emailVerified: true, jti: randomUUID() },
        { secret: process.env.JWT_SECRET, expiresIn: '5m' },
      );
    const as = (path: string) =>
      context.http().get(url(path)).set('Authorization', `Bearer ${token}`);

    await as('/admin/requests').expect(200);
    await as(`/admin/requests/${created.body.id as string}`).expect(200);
    await as('/admin/users').expect(403);
    await as('/admin/pricing/rates/versions').expect(403);
    await as('/admin/chat/sessions').expect(403);
    await as('/admin/requests?archived=true').expect(403);

    const me = await as('/auth/me').expect(200);
    expect(me.body.permissions).toEqual(TEST_ROLE_PERMISSIONS);
  });
});
