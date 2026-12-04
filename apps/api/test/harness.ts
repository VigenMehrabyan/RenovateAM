import { Test } from '@nestjs/testing';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { Client } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { API_PREFIX, configureApp } from '../src/bootstrap';
import { MemoryEmailChannel } from '../src/modules/notifications/channels/memory-email.channel';
import { MemoryStorage } from '../src/modules/files/storage/memory.storage';
import { DEFAULT_RATE_VALUES } from '../src/modules/pricing/pricing.service';
import { UserRole } from '../src/generated/prisma/enums';
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator';
import { ALLOW_PENDING_PASSWORD_CHANGE_KEY } from '../src/common/decorators/allow-pending-password-change.decorator';
import { PERMISSIONS_KEY } from '../src/common/decorators/require-permissions.decorator';

/** Доступна ли реальная БД для интеграционных тестов. */
export const DATABASE_AVAILABLE = Boolean(
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL,
);

const TABLES = [
  'admin_actions',
  'chat_deleted_model_calls',
  'chat_messages',
  'chat_sessions',
  'comment_files',
  'comments',
  'status_log',
  'decisions',
  'quotes',
  'files',
  'requests',
  'quick_estimates',
  'pricing_rates',
  'rate_versions',
  'refresh_tokens',
  'password_reset_tokens',
  'verification_tokens',
  'users',
];

export interface TestContext {
  app: INestApplication;
  mail: MemoryEmailChannel;
  storage: MemoryStorage;
  db: Client;
  http: () => request.Agent;
  close: () => Promise<void>;
  reset: () => Promise<void>;
}

/** Адрес объекта — обязательное поле заявки (адрес принадлежит заявке, не профилю). */
export const ADDRESS = 'Ереван, Абовяна 5, кв. 12';

export function url(path: string): string {
  return `/${API_PREFIX}${path}`;
}

export interface TestContextOptions {
  /**
   * Подмена провайдеров в графе приложения.
   *
   * Нужна там, где настоящая зависимость уходит в интернет: тесты чат-бота
   * ставят заглушку вместо провайдера языковой модели, чтобы в прогоне не
   * было ни одного обращения к api.anthropic.com.
   */
  overrides?: Array<{ token: unknown; value: unknown }>;
}

/** Поднимает приложение целиком — тот же конвейер, что и в проде. */
export async function createTestContext(options: TestContextOptions = {}): Promise<TestContext> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  for (const override of options.overrides ?? []) {
    builder = builder.overrideProvider(override.token).useValue(override.value);
  }
  const moduleRef = await builder.compile();
  const app = configureApp(moduleRef.createNestApplication());
  await app.init();

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  const context: TestContext = {
    app,
    mail: app.get(MemoryEmailChannel),
    storage: app.get(MemoryStorage),
    db,
    http: () => request(app.getHttpServer() as App),
    close: async () => {
      await db.end();
      await app.close();
    },
    reset: async () => {
      await db.query(`TRUNCATE ${TABLES.map((table) => `"${table}"`).join(', ')} CASCADE`);
      await seedRates(db);
      context.mail.clear();
      context.storage.clear();
    },
  };

  await context.reset();
  return context;
}

/** Активная версия ставок: без неё расчёт невозможен. */
export async function seedRates(
  db: Client,
  overrides: Record<string, number> = {},
): Promise<string> {
  await db.query(`UPDATE "rate_versions" SET "is_active" = FALSE WHERE "is_active" = TRUE`);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO "rate_versions" ("id", "note", "is_active", "created_at")
     VALUES (gen_random_uuid(), 'test', TRUE, now()) RETURNING "id"`,
  );
  const versionId = rows[0]!.id;
  const values = { ...DEFAULT_RATE_VALUES, ...overrides };
  for (const [key, value] of Object.entries(values)) {
    await db.query(
      `INSERT INTO "pricing_rates" ("id", "version_id", "key", "value")
       VALUES (gen_random_uuid(), $1, $2, $3)`,
      [versionId, key, value],
    );
  }
  return versionId;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
}

let userCounter = 0;

/** Регистрирует клиента; verified=true подтверждает e-mail по реальной ссылке из письма. */
export async function createClient(
  context: TestContext,
  options: { verified?: boolean; phone?: string } = {},
): Promise<TestUser> {
  userCounter += 1;
  const email = `client${userCounter}.${Date.now()}@example.com`;
  const password = 'Password1';

  const registerResponse = await context
    .http()
    .post(url('/auth/register'))
    .send({
      fullName: `Client ${userCounter}`,
      email,
      phone: options.phone ?? '+37411000001',
      address: 'Yerevan, Abovyan 1',
      password,
      locale: 'RU',
    })
    .expect(201);

  if (options.verified !== false) {
    const token = extractVerificationToken(context, email);
    await context.http().post(url('/auth/verify')).send({ token }).expect(200);
  }

  const loginResponse = await context
    .http()
    .post(url('/auth/login'))
    .send({ email, password })
    .expect(200);

  return {
    id: (registerResponse.body as { userId: string }).userId,
    email,
    password,
    accessToken: (loginResponse.body as { accessToken: string }).accessToken,
  };
}

/**
 * Телефон сотрудника, уникальный в прогоне: среди действующих сотрудников
 * номер уникален (частичный индекс users_staff_phone_key, миграция 0008),
 * и общий номер уронил бы любой тест с двумя сотрудниками.
 */
export function uniqueStaffPhone(): string {
  userCounter += 1;
  return `+374110${String(userCounter % 100_000).padStart(5, '0')}`;
}

/**
 * Создаёт сотрудника напрямую в БД, минуя раздел «Сотрудники»: так тесты
 * получают сотрудника с известным паролем и без флага смены пароля.
 */
export async function createStaff(
  context: TestContext,
  role: UserRole = UserRole.ESTIMATOR,
): Promise<TestUser> {
  const phone = uniqueStaffPhone();
  const email = `staff${userCounter}.${Date.now()}@example.com`;
  const password = 'Password1';
  const bcrypt = await import('bcryptjs');

  const { rows } = await context.db.query<{ id: string }>(
    `INSERT INTO "users"
       ("id","full_name","email","email_verified_at","phone","address","password_hash","role","locale","created_at","updated_at")
     VALUES (gen_random_uuid(), $1, $2, now(), $5, 'Yerevan', $3, $4, 'RU', now(), now())
     RETURNING "id"`,
    [`Staff ${userCounter}`, email, await bcrypt.hash(password, 10), role, phone],
  );

  const loginResponse = await context
    .http()
    .post(url('/auth/login'))
    .send({ email, password })
    .expect(200);

  return {
    id: rows[0]!.id,
    email,
    password,
    accessToken: (loginResponse.body as { accessToken: string }).accessToken,
  };
}

/** Достаёт токен верификации из письма, отправленного в память. */
export function extractVerificationToken(context: TestContext, email: string): string {
  const message = context.mail.lastTo(email);
  if (!message) throw new Error(`письмо верификации для ${email} не отправлено`);
  const match = /token=([A-Za-z0-9_-]+)/.exec(message.text);
  if (!match?.[1]) throw new Error(`в письме нет ссылки верификации: ${message.text}`);
  return match[1];
}

/** Достаёт токен восстановления пароля из письма, отправленного в память. */
export function extractResetToken(context: TestContext, email: string): string {
  const message = context.mail.lastTo(email);
  if (!message) throw new Error(`письмо восстановления для ${email} не отправлено`);
  const match = /\/reset\?token=([A-Za-z0-9_-]+)/.exec(message.text);
  if (!match?.[1]) throw new Error(`в письме нет ссылки восстановления: ${message.text}`);
  return match[1];
}

/** Быстрый расчёт по стандартному пакету. */
export async function createEstimate(
  context: TestContext,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const response = await context
    .http()
    .post(url('/pricing/estimate'))
    .send({
      areaSqm: 80,
      objectType: 'APARTMENT',
      workScope: 'TURNKEY',
      finishPackage: 'STANDARD',
      condition: 'NEW_BUILDING',
      ceilingHeight: 'UP_TO_3M',
      locale: 'RU',
      ...overrides,
    })
    .expect(201);
  return (response.body as { id: string }).id;
}

/** Полный цикл загрузки файла: ссылка → «загрузка» в хранилище → подтверждение. */
export async function uploadFile(
  context: TestContext,
  user: TestUser,
  options: { kind?: 'BTI' | 'DESIGN'; name?: string; mime?: string; size?: number } = {},
): Promise<string> {
  const name = options.name ?? 'plan.pdf';
  const mime = options.mime ?? 'application/pdf';
  const size = options.size ?? 1024;

  const response = await context
    .http()
    .post(url('/files/upload-url'))
    .set('Authorization', `Bearer ${user.accessToken}`)
    .send({ kind: options.kind ?? 'BTI', originalName: name, mime, size })
    .expect(201);

  const fileId = (response.body as { fileId: string }).fileId;
  const { rows } = await context.db.query<{ storage_key: string }>(
    'SELECT "storage_key" FROM "files" WHERE "id" = $1',
    [fileId],
  );
  // Имитация PUT в R2 по подписанной ссылке.
  context.storage.completeUpload(rows[0]!.storage_key, Buffer.alloc(size, 1), mime);

  await context
    .http()
    .post(url(`/files/${fileId}/confirm`))
    .set('Authorization', `Bearer ${user.accessToken}`)
    .expect(200);

  return fileId;
}

/**
 * Ждёт, пока запрос приложения встанет в очередь за блокировкой строки.
 *
 * Так тест воспроизводит гонку детерминированно: держит строку `FOR UPDATE`
 * в своей транзакции, запускает запрос, дожидается, что тот упёрся в
 * блокировку, меняет строку и только потом отпускает.
 *
 * `queryLike` (шаблон LIKE) уточняет, какой именно запрос должен ждать: когда
 * до нужной блокировки запрос может упереться в другую, тест иначе поменял
 * бы строку слишком рано и проверял бы не ту защиту.
 */
export async function waitForLockWaiter(db: Client, queryLike = '%'): Promise<void> {
  // До блокировки запрос может считать bcrypt (cost 12, по 1-2 секунды на
  // медленной машине), отсюда запас в 15 секунд.
  //
  // Опрос идёт внутри транзакции теста, а pg_stat_activity читается один раз
  // на транзакцию и дальше отдаётся из кэша: без сброса снимка цикл видел бы
  // первый снимок до конца и не дождался бы запроса, который дошёл до
  // блокировки позже первого опроса.
  for (let attempt = 0; attempt < 1500; attempt += 1) {
    await db.query('SELECT pg_stat_clear_snapshot()');
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database() AND query LIKE $1`,
      [queryLike],
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('запрос приложения так и не упёрся в блокировку');
}

/** Владелец: SUPER_ADMIN напрямую в БД (через API его не создать, К-Д.4). */
export async function createSuperAdmin(context: TestContext): Promise<TestUser> {
  return createStaff(context, UserRole.SUPER_ADMIN);
}

/** Последнее письмо с временным паролем этому адресату (STAFF_INVITE или STAFF_TEMP_PASSWORD). */
export function lastPasswordEmail(context: TestContext, email: string) {
  const message = [...context.mail.all()]
    .reverse()
    .find(
      (item) =>
        item.to === email && (item.type === 'STAFF_INVITE' || item.type === 'STAFF_TEMP_PASSWORD'),
    );
  if (!message) throw new Error(`письма с паролем для ${email} нет`);
  return message;
}

/** Временный пароль из последнего письма сотруднику: строка «Временный пароль: ...». */
export function extractTemporaryPassword(context: TestContext, email: string): string {
  const message = lastPasswordEmail(context, email);
  const match =
    /(?:Временный пароль|Temporary password|Ժամանակավոր գաղտնաբառ): ([A-Za-z0-9]+)/.exec(
      message.text,
    );
  if (!match?.[1]) throw new Error(`в письме нет временного пароля`);
  return match[1];
}

/** Маршрут приложения с метаданными обработчика. */
export interface AppRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Полный путь с префиксом, параметры как в объявлении: `/api/v1/admin/staff/:id`. */
  path: string;
  isPublic: boolean;
  allowPendingPasswordChange: boolean;
  permissions: string[];
}

/**
 * Все маршруты приложения, снятые с контроллеров, которые Nest реально
 * подключил, а не выписанные руками: новый эндпоинт попадает в проверки
 * сам. Тот же список сверяется с роутером Express (`routerSignatures`).
 */
export function listRoutes(context: TestContext): AppRoute[] {
  const routes: AppRoute[] = [];
  const modules = context.app.get(ModulesContainer);
  for (const moduleRef of modules.values()) {
    for (const wrapper of moduleRef.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!controller) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const handler = proto[name];
        if (typeof handler !== 'function') continue;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (path === undefined || method === undefined) continue;
        const meta = <T>(key: string): T | undefined =>
          (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as
            T | undefined;
        for (const sub of Array.isArray(path) ? path : [path]) {
          routes.push({
            method: RequestMethod[method] as AppRoute['method'],
            path: joinPath(API_PREFIX, base, sub),
            isPublic: meta<boolean>(IS_PUBLIC_KEY) === true,
            allowPendingPasswordChange:
              Reflect.getMetadata(ALLOW_PENDING_PASSWORD_CHANGE_KEY, handler) === true,
            permissions: [
              ...((Reflect.getMetadata(PERMISSIONS_KEY, controller) as string[] | undefined) ?? []),
              ...((Reflect.getMetadata(PERMISSIONS_KEY, handler) as string[] | undefined) ?? []),
            ],
          });
        }
      }
    }
  }
  return routes;
}

/** Подписи «МЕТОД путь» всех маршрутов роутера Express: сверка полноты listRoutes. */
export function routerSignatures(context: TestContext): string[] {
  const instance = context.app.getHttpAdapter().getInstance() as {
    router?: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> };
  };
  const signatures: string[] = [];
  for (const layer of instance.router?.stack ?? []) {
    if (!layer.route) continue;
    for (const [method, enabled] of Object.entries(layer.route.methods)) {
      if (enabled && method !== '_all')
        signatures.push(`${method.toUpperCase()} ${layer.route.path}`);
    }
  }
  return signatures;
}

function joinPath(...parts: string[]): string {
  return (
    '/' +
    parts
      .flatMap((part) => part.split('/'))
      .filter((segment) => segment !== '')
      .join('/')
  );
}

export interface CreatedStaff {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  /** Временный пароль из письма, а не из ответа API: в ответе его нет. */
  temporaryPassword: string;
  /** Тело ответа создания целиком. */
  body: Record<string, unknown>;
}

let createdCounter = 0;

/** Создаёт сотрудника через раздел «Сотрудники» от лица владельца. */
export async function createStaffViaApi(
  context: TestContext,
  owner: TestUser,
  overrides: Partial<{ fullName: string; email: string; phone: string; role: string }> = {},
): Promise<CreatedStaff> {
  createdCounter += 1;
  const payload = {
    fullName: `Анна Петросян`,
    email: `anna${createdCounter}.${Date.now()}@example.com`,
    phone: uniqueStaffPhone(),
    role: 'ADMIN',
    ...overrides,
  };
  const response = await context
    .http()
    .post(url('/admin/staff'))
    .set('Authorization', `Bearer ${owner.accessToken}`)
    .send(payload)
    .expect(201);
  const body = response.body as { staff: { id: string; email: string } };
  return {
    id: body.staff.id,
    email: body.staff.email,
    phone: payload.phone,
    fullName: payload.fullName,
    temporaryPassword: extractTemporaryPassword(context, body.staff.email),
    body: response.body as Record<string, unknown>,
  };
}

/** Пароль, который сотрудник задаёт себе вместо временного. */
export const OWN_STAFF_PASSWORD = 'MyOwnPassw0rd';

/**
 * Первый вход временным паролем и смена его на свой: дальше сотрудник
 * работает как обычно. Возвращает пользователя с токеном после смены.
 */
export async function activateStaff(context: TestContext, staff: CreatedStaff): Promise<TestUser> {
  const login = await context
    .http()
    .post(url('/auth/login'))
    .send({ email: staff.email, password: staff.temporaryPassword })
    .expect(200);
  const changed = await context
    .http()
    .post(url('/auth/change-password'))
    .set('Authorization', `Bearer ${login.body.accessToken as string}`)
    .send({ currentPassword: staff.temporaryPassword, newPassword: OWN_STAFF_PASSWORD })
    .expect(200);
  return {
    id: staff.id,
    email: staff.email,
    password: OWN_STAFF_PASSWORD,
    accessToken: changed.body.accessToken as string,
  };
}

/** Значение cookie refresh из ответа входа или смены пароля. */
export function refreshCookie(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : [];
  const cookie = list.find((item) => item.startsWith('renovateam_rt='));
  if (!cookie) throw new Error('cookie refresh не выставлен');
  return cookie.split(';')[0]!;
}
