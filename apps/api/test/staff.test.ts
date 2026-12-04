import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as bcrypt from 'bcryptjs';
import {
  ADDRESS,
  DATABASE_AVAILABLE,
  OWN_STAFF_PASSWORD,
  activateStaff,
  createClient,
  createStaff,
  createStaffViaApi,
  createSuperAdmin,
  createTestContext,
  extractResetToken,
  extractTemporaryPassword,
  lastPasswordEmail,
  refreshCookie,
  uniqueStaffPhone,
  url,
  type TestContext,
  type TestUser,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';
import { ASSIGNABLE_ROLES } from '../src/modules/auth/staff/staff-roles';
import {
  STAFF_PHONE_UNIQUE_INDEX,
  StaffRepository,
} from '../src/modules/auth/staff/staff.repository';

/**
 * Раздел «Сотрудники» (docs/requirements/2026-12-admin-users-plan.md, §3.3):
 * список, карточка, создание, письмо с паролем, правка, новый пароль, роль,
 * мягкое удаление, защита от самоблокировки, журнал действий.
 */

const MISSING = '00000000-0000-4000-8000-000000000000';
const auth = (user: { accessToken: string }) => ({ Authorization: `Bearer ${user.accessToken}` });

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  address: string;
  password_hash: string;
  role: string;
  locale: string;
  email_verified_at: Date | null;
  must_change_password: boolean;
  temp_password_expires_at: Date | null;
  temp_password_email_sent: boolean | null;
  deleted_at: Date | null;
  created_by_id: string | null;
}

interface AuditRow {
  actor_id: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string;
  target_number: number | null;
  operation_size: number;
  details: Record<string, unknown>;
}

describe.skipIf(!DATABASE_AVAILABLE)('раздел «Сотрудники» (интеграция)', () => {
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

  async function userRow(id: string): Promise<UserRow> {
    const { rows } = await context.db.query<UserRow>('SELECT * FROM "users" WHERE "id" = $1', [id]);
    return rows[0]!;
  }

  async function staffActions(action?: string): Promise<AuditRow[]> {
    const { rows } = await context.db.query<AuditRow>(
      `SELECT * FROM "admin_actions" WHERE "target_type" = 'STAFF_USER'
         ${action ? 'AND "action" = $1' : ''} ORDER BY "created_at"`,
      action ? [action] : [],
    );
    return rows;
  }

  function login(email: string, password: string) {
    return context.http().post(url('/auth/login')).send({ email, password });
  }

  function post(path: string, user: TestUser, body?: Record<string, unknown>) {
    const call = context.http().post(url(path)).set(auth(user));
    return body ? call.send(body) : call;
  }

  function patch(path: string, user: TestUser, body: Record<string, unknown>) {
    return context.http().patch(url(path)).set(auth(user)).send(body);
  }

  // --- список и карточка ----------------------------------------------------

  describe('список и карточка', () => {
    it('сотрудники без удалённых и клиентов, новые сверху, при равной дате по id (К-А.3)', async () => {
      const estimator = await createStaff(context, UserRole.ESTIMATOR);
      const admin = await createStaffViaApi(context, owner);
      const gone = await createStaffViaApi(context, owner);
      await context
        .http()
        .delete(url(`/admin/staff/${gone.id}`))
        .set(auth(owner))
        .expect(204);
      await createClient(context);
      // Равная дата у сметчика и админа: порядок решает id по убыванию.
      await context.db.query(
        `UPDATE "users" SET "created_at" = '2026-12-01T10:00:00Z' WHERE "id" = ANY($1::uuid[])`,
        [[estimator.id, admin.id]],
      );
      await context.db.query(
        `UPDATE "users" SET "created_at" = '2026-11-01T10:00:00Z' WHERE "id" = $1`,
        [owner.id],
      );

      const response = await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200);
      const ids = (response.body.items as Array<{ id: string }>).map((item) => item.id);
      const tied = [estimator.id, admin.id].sort().reverse();
      expect(ids).toEqual([...tied, owner.id]);
      expect(response.body.assignableRoles).toEqual(['ADMIN']);
      expect(response.body.tempPasswordTtlHours).toBe(72);

      const text = JSON.stringify(response.body);
      expect(text).not.toMatch(/password_?hash/i);
      expect(text).not.toContain(admin.temporaryPassword);
    });

    it('строка владельца «Это вы», чужой SUPER_ADMIN без действий, ADMIN со всеми (контракт §3.3)', async () => {
      const other = await createSuperAdmin(context);
      const admin = await createStaffViaApi(context, owner);
      const response = await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200);
      const byId = new Map(
        (response.body.items as Array<{ id: string; isSelf: boolean; can: unknown }>).map(
          (item) => [item.id, item],
        ),
      );
      expect(byId.get(owner.id)).toMatchObject({
        isSelf: true,
        can: {
          edit: true,
          editEmail: false,
          resetPassword: false,
          changeRole: false,
          delete: false,
        },
      });
      expect(byId.get(other.id)).toMatchObject({
        isSelf: false,
        can: {
          edit: false,
          editEmail: false,
          resetPassword: false,
          changeRole: false,
          delete: false,
        },
      });
      expect(byId.get(admin.id)).toMatchObject({
        isSelf: false,
        can: { edit: true, editEmail: true, resetPassword: true, changeRole: true, delete: true },
      });
    });

    it('строка сотрудника: поля контракта, кем создан, статус пароля', async () => {
      const admin = await createStaffViaApi(context, owner, { fullName: 'Анна Петросян' });
      const response = await context
        .http()
        .get(url(`/admin/staff/${admin.id}`))
        .set(auth(owner))
        .expect(200);
      const staff = response.body.staff as Record<string, unknown>;
      expect(Object.keys(staff).sort()).toEqual(
        [
          'id',
          'fullName',
          'email',
          'phone',
          'role',
          'mustChangePassword',
          'tempPasswordExpiresAt',
          'tempPasswordExpired',
          'passwordState',
          'passwordEmailSent',
          'createdAt',
          'createdBy',
          'isSelf',
          'can',
        ].sort(),
      );
      expect(staff).toMatchObject({
        id: admin.id,
        fullName: 'Анна Петросян',
        email: admin.email,
        phone: admin.phone,
        role: 'ADMIN',
        mustChangePassword: true,
        tempPasswordExpired: false,
        passwordState: 'PENDING',
        passwordEmailSent: true,
        createdBy: { id: owner.id, fullName: expect.any(String) },
      });
      expect(response.body.assignableRoles).toEqual(['ADMIN']);
      expect(response.body.tempPasswordTtlHours).toBe(72);
    });

    it('карточка: своя и чужая 200; клиент, удалённый, несуществующий 404; не UUID 400', async () => {
      const admin = await createStaffViaApi(context, owner);
      const gone = await createStaffViaApi(context, owner);
      await context
        .http()
        .delete(url(`/admin/staff/${gone.id}`))
        .set(auth(owner))
        .expect(204);
      const client = await createClient(context);
      const get = (id: string) =>
        context
          .http()
          .get(url(`/admin/staff/${id}`))
          .set(auth(owner));

      expect((await get(owner.id).expect(200)).body.staff.isSelf).toBe(true);
      await get(admin.id).expect(200);
      for (const id of [client.id, gone.id, MISSING]) {
        const response = await get(id).expect(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
      const malformed = await get('not-a-uuid').expect(400);
      expect(malformed.body.error.code).toBe('MALFORMED_REQUEST');
    });
  });

  // --- создание -------------------------------------------------------------

  describe('создание', () => {
    it('201: строка в БД, письмо с паролем, в ответе пароля нет (К-А.11, К-Б.2, К-Б.3)', async () => {
      const before = Date.now();
      const created = await createStaffViaApi(context, owner, {
        fullName: '  Анна Петросян  ',
        email: '  Anna.New@Example.COM ',
      });
      const row = await userRow(created.id);

      expect(row).toMatchObject({
        full_name: 'Анна Петросян',
        email: 'anna.new@example.com',
        role: 'ADMIN',
        locale: 'RU',
        address: 'Yerevan',
        must_change_password: true,
        temp_password_email_sent: true,
        created_by_id: owner.id,
        deleted_at: null,
      });
      expect(row.email_verified_at).not.toBeNull();
      const ttl = row.temp_password_expires_at!.getTime() - before;
      expect(ttl).toBeGreaterThan(72 * 3600_000 - 60_000);
      expect(ttl).toBeLessThan(72 * 3600_000 + 60_000);

      // Хеш bcrypt cost 12 именно того пароля, что ушёл письмом.
      expect(row.password_hash).toMatch(/^\$2[aby]\$12\$/);
      expect(await bcrypt.compare(created.temporaryPassword, row.password_hash)).toBe(true);

      const letter = lastPasswordEmail(context, 'anna.new@example.com');
      expect(letter.type).toBe('STAFF_INVITE');
      expect(created.body.passwordEmailSent).toBe(true);
      expect(JSON.stringify(created.body)).not.toContain(created.temporaryPassword);
      expect(JSON.stringify(created.body)).not.toMatch(/password_?hash/i);

      // Вход паролем из письма открывает сессию с флагом смены.
      const signedIn = await login('anna.new@example.com', created.temporaryPassword).expect(200);
      expect(signedIn.body.user.mustChangePassword).toBe(true);
      expect(signedIn.body.user.role).toBe('ADMIN');
    });

    it('все ошибки тела одним ответом, ничего не создано (К-А.10)', async () => {
      const response = await post('/admin/staff', owner, {
        fullName: '   ',
        email: 'not-an-email',
        phone: '091123456',
        role: 'ADMIN',
      }).expect(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      const fields = new Set(
        (response.body.error.details as Array<{ field: string }>).map((item) => item.field),
      );
      expect([...fields].sort()).toEqual(['email', 'fullName', 'phone']);
      const { rows } = await context.db.query(`SELECT 1 FROM "users" WHERE "id" <> $1`, [owner.id]);
      expect(rows).toHaveLength(0);
    });

    it('имя: 2-200 после обрезки, буквы трёх алфавитов, пробел, дефис, апостроф, точка (К-А.6)', async () => {
      const bad = ['A', 'А'.repeat(201), 'Anna1', '-Anna', 'Anna_B', 'Anna@', '日本'];
      for (const fullName of bad) {
        const response = await post('/admin/staff', owner, {
          fullName,
          email: `bad${Math.random()}@example.com`,
          phone: uniqueStaffPhone(),
          role: 'ADMIN',
        });
        expect(response.status, fullName).toBe(422);
        expect(response.body.error.details, fullName).toContainEqual({
          field: 'fullName',
          code: 'INVALID',
        });
      }
      const good = ["Анна-Мария О'Нил", 'Աննա Պետրոսյան', 'J. R. Smith', 'Ян', 'А'.repeat(200)];
      for (const fullName of good) {
        await post('/admin/staff', owner, {
          fullName,
          email: `good${Math.random()}@example.com`,
          phone: uniqueStaffPhone(),
          role: 'ADMIN',
        }).expect(201);
      }
    });

    it('почта: формат и до 320; телефон только +374XXXXXXXX (К-А.7, К-А.8)', async () => {
      const longEmail = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(63)}.am`;
      expect(longEmail.length).toBeGreaterThan(320);
      for (const [field, value] of [
        ['email', longEmail],
        ['email', 'anna@'],
        ['phone', '+3749112345'],
        ['phone', '+374 91 123456'],
        ['phone', '091123456'],
      ] as const) {
        const response = await post('/admin/staff', owner, {
          fullName: 'Анна',
          email: 'ok@example.com',
          phone: uniqueStaffPhone(),
          role: 'ADMIN',
          [field]: value,
        });
        expect(response.status, `${field}=${value}`).toBe(422);
        expect(response.body.error.details[0].field).toBe(field);
      }
    });

    it('роль только из ASSIGNABLE_STAFF_ROLES, по умолчанию её нет (К-А.9, К-Д.7)', async () => {
      for (const role of ['SUPER_ADMIN', 'ESTIMATOR', 'CLIENT', 'garbage', '']) {
        const response = await post('/admin/staff', owner, {
          fullName: 'Анна',
          email: `r${Math.random()}@example.com`,
          phone: uniqueStaffPhone(),
          role,
        });
        expect(response.status, role).toBe(422);
        expect(response.body.error.code, role).toBe('ROLE_NOT_ASSIGNABLE');
        expect(response.body.error.details, role).toEqual([
          { field: 'role', code: 'NOT_ASSIGNABLE' },
        ]);
      }
      const missing = await post('/admin/staff', owner, {
        fullName: 'Анна',
        email: 'nor@example.com',
        phone: uniqueStaffPhone(),
      }).expect(422);
      expect(missing.body.error.details).toContainEqual({ field: 'role', code: 'INVALID' });

      // Права и пароль в теле не передать: лишние поля отвергаются.
      for (const extra of [{ password: 'Password1' }, { permissions: ['staff.read'] }]) {
        await post('/admin/staff', owner, {
          fullName: 'Анна',
          email: 'extra@example.com',
          phone: uniqueStaffPhone(),
          role: 'ADMIN',
          ...extra,
        }).expect(422);
      }
      const { rows } = await context.db.query(`SELECT 1 FROM "users" WHERE "id" <> $1`, [owner.id]);
      expect(rows).toHaveLength(0);
    });

    it('почта клиента 409 в любом регистре, клиент не становится сотрудником; телефон клиента допустим', async () => {
      const client = await createClient(context, { phone: '+37491555555' });
      const taken = await post('/admin/staff', owner, {
        fullName: 'Анна',
        email: client.email.toUpperCase(),
        phone: uniqueStaffPhone(),
        role: 'ADMIN',
      }).expect(409);
      expect(taken.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
      expect(taken.body.error.details).toEqual([{ field: 'email', code: 'TAKEN' }]);
      expect((await userRow(client.id)).role).toBe('CLIENT');

      await createStaffViaApi(context, owner, { phone: '+37491555555' });
    });

    it('телефон действующего сотрудника 409 PHONE_ALREADY_USED; занято оба поля: код почты и оба поля', async () => {
      const first = await createStaffViaApi(context, owner);
      const phone = await post('/admin/staff', owner, {
        fullName: 'Анна',
        email: 'other@example.com',
        phone: first.phone,
        role: 'ADMIN',
      }).expect(409);
      expect(phone.body.error.code).toBe('PHONE_ALREADY_USED');
      expect(phone.body.error.details).toEqual([{ field: 'phone', code: 'TAKEN' }]);

      const both = await post('/admin/staff', owner, {
        fullName: 'Анна',
        email: first.email,
        phone: first.phone,
        role: 'ADMIN',
      }).expect(409);
      expect(both.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
      expect(both.body.error.details).toEqual([
        { field: 'email', code: 'TAKEN' },
        { field: 'phone', code: 'TAKEN' },
      ]);
    });

    // Гонку здесь ловит проверка в коде: bcryptjs держит цикл событий, и
    // запросы фактически идут по очереди. Что уникальность держит индекс,
    // доказывают тесты блока «индекс телефона сотрудника» ниже.
    it('два параллельных создания с одним телефоном: один 201, один 409 (К-А.8)', async () => {
      const phone = uniqueStaffPhone();
      const responses = await Promise.all(
        ['race1@example.com', 'race2@example.com'].map((email) =>
          post('/admin/staff', owner, { fullName: 'Анна', email, phone, role: 'ADMIN' }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
      const conflict = responses.find((response) => response.status === 409)!;
      expect(conflict.body.error.code).toBe('PHONE_ALREADY_USED');
      const { rows } = await context.db.query(
        `SELECT 1 FROM "users" WHERE "phone" = $1 AND "deleted_at" IS NULL`,
        [phone],
      );
      expect(rows).toHaveLength(1);
    });

    it('два параллельных создания с одной почтой: один 201, один 409 EMAIL_ALREADY_REGISTERED', async () => {
      const responses = await Promise.all(
        [uniqueStaffPhone(), uniqueStaffPhone()].map((phone) =>
          post('/admin/staff', owner, {
            fullName: 'Анна',
            email: 'same@example.com',
            phone,
            role: 'ADMIN',
          }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
      expect(responses.find((response) => response.status === 409)!.body.error.code).toBe(
        'EMAIL_ALREADY_REGISTERED',
      );
    });

    it('журнал STAFF_CREATE: id и роль, без контактов и пароля (К-А.14)', async () => {
      const created = await createStaffViaApi(context, owner);
      const [row] = await staffActions('STAFF_CREATE');
      expect(row).toMatchObject({
        actor_id: owner.id,
        actor_role: 'SUPER_ADMIN',
        target_type: 'STAFF_USER',
        target_id: created.id,
        target_number: null,
        operation_size: 1,
        details: { role: 'ADMIN', passwordEmailSent: true },
      });
    });
  });

  // --- индекс телефона сотрудника --------------------------------------------

  /**
   * Уникальность телефона держит частичный индекс users_staff_phone_key, а
   * не проверка в коде (К-А.8): проверка и запись разнесены во времени, и
   * гонка двух запросов проходит между ними. Здесь проверка в коде
   * подменена на «свободно», как будто второй запрос прочитал базу раньше
   * записи первого; ответ 409 возможен только от индекса.
   */
  describe('индекс телефона сотрудника (К-А.8)', () => {
    it('создание с занятым телефоном мимо проверки в коде: 409 PHONE_ALREADY_USED от индекса', async () => {
      const first = await createStaffViaApi(context, owner);
      const repository = context.app.get(StaffRepository);
      const check = vi.spyOn(repository, 'isPhoneTakenByStaff').mockResolvedValue(false);
      try {
        const response = await post('/admin/staff', owner, {
          fullName: 'Анна',
          email: 'bypass@example.com',
          phone: first.phone,
          role: 'ADMIN',
        });
        expect(check).toHaveBeenCalledWith(first.phone);
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('PHONE_ALREADY_USED');
        expect(response.body.error.details).toEqual([{ field: 'phone', code: 'TAKEN' }]);
      } finally {
        check.mockRestore();
      }
      const { rows } = await context.db.query(`SELECT 1 FROM "users" WHERE "phone" = $1`, [
        first.phone,
      ]);
      expect(rows).toHaveLength(1);
      expect(context.mail.lastTo('bypass@example.com')).toBeUndefined();
      expect(await staffActions('STAFF_CREATE')).toHaveLength(1);
    });

    it('правка на занятый телефон мимо проверки в коде: 409 PHONE_ALREADY_USED, строка прежняя', async () => {
      const first = await createStaffViaApi(context, owner);
      const second = await createStaffViaApi(context, owner);
      const repository = context.app.get(StaffRepository);
      const mutate = repository.mutate.bind(repository);
      let bypassed = 0;
      const spy = vi.spyOn(repository, 'mutate').mockImplementation(((id, fn) =>
        mutate(id, (current, tx) =>
          fn(current, {
            ...tx,
            phoneTakenByOtherStaff: async () => {
              bypassed += 1;
              return false;
            },
          }),
        )) as StaffRepository['mutate']);
      try {
        const response = await patch(`/admin/staff/${second.id}`, owner, {
          fullName: 'Новое Имя',
          phone: first.phone,
        });
        expect(bypassed).toBe(1);
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('PHONE_ALREADY_USED');
        expect(response.body.error.details).toEqual([{ field: 'phone', code: 'TAKEN' }]);
      } finally {
        spy.mockRestore();
      }
      // Транзакция откатилась целиком: и телефон, и имя прежние.
      const row = await userRow(second.id);
      expect(row.phone).toBe(second.phone);
      expect(row.full_name).toBe(second.fullName);
      expect(await staffActions('STAFF_UPDATE')).toEqual([]);
    });

    it('в базе: два действующих сотрудника с одним телефоном не вставляются; клиенты и удалённые могут', async () => {
      const phone = uniqueStaffPhone();
      const insert = (role: string, email: string, deleted = false) =>
        context.db.query(
          `INSERT INTO "users"
             ("id","full_name","email","phone","address","password_hash","role","locale",
              "deleted_at","created_at","updated_at")
           VALUES (gen_random_uuid(), 'Тест', $1, $2, 'Yerevan', 'x', $3, 'RU',
                   ${deleted ? 'now()' : 'NULL'}, now(), now())`,
          [email, phone, role],
        );

      await insert('ESTIMATOR', 'idx-staff1@example.com');
      const duplicate = await insert('ADMIN', 'idx-staff2@example.com').then(
        () => null,
        (error: { code?: string; constraint?: string }) => error,
      );
      expect(duplicate).toMatchObject({ code: '23505', constraint: STAFF_PHONE_UNIQUE_INDEX });

      // Вне индекса: клиенты с тем же номером и удалённый сотрудник.
      await insert('CLIENT', 'idx-client1@example.com');
      await insert('CLIENT', 'idx-client2@example.com');
      await insert('ADMIN', 'idx-gone@example.com', true);
      const { rows } = await context.db.query<{ role: string; deleted: boolean }>(
        `SELECT "role", "deleted_at" IS NOT NULL AS "deleted" FROM "users"
          WHERE "phone" = $1 ORDER BY "email"`,
        [phone],
      );
      expect(rows).toEqual([
        { role: 'CLIENT', deleted: false },
        { role: 'CLIENT', deleted: false },
        { role: 'ADMIN', deleted: true },
        { role: 'ESTIMATOR', deleted: false },
      ]);
    });
  });

  // --- отказ почтового канала ----------------------------------------------

  describe('письмо с паролем не принято (К-А.13 в редакции §0)', () => {
    it('создание 201 с passwordEmailSent: false, исход хранится до следующего письма', async () => {
      context.mail.failDelivery('Resend: domain is not verified (тест)');
      const response = await post('/admin/staff', owner, {
        fullName: 'Анна',
        email: 'nomail@example.com',
        phone: uniqueStaffPhone(),
        role: 'ADMIN',
      }).expect(201);
      expect(response.body.passwordEmailSent).toBe(false);
      expect(response.body.staff.passwordEmailSent).toBe(false);
      const id = response.body.staff.id as string;
      expect((await userRow(id)).temp_password_email_sent).toBe(false);
      expect((await staffActions('STAFF_CREATE'))[0]!.details).toEqual({
        role: 'ADMIN',
        passwordEmailSent: false,
      });

      // Переживает перезагрузку: список и карточка отдают тот же исход.
      const list = await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200);
      expect(
        (list.body.items as Array<{ id: string; passwordEmailSent: boolean | null }>).find(
          (item) => item.id === id,
        )!.passwordEmailSent,
      ).toBe(false);
      const card = await context
        .http()
        .get(url(`/admin/staff/${id}`))
        .set(auth(owner));
      expect(card.body.staff.passwordEmailSent).toBe(false);

      // Почта снова работает: новый пароль, новое письмо, новый исход.
      context.mail.deliverNormally();
      const resent = await post(`/admin/staff/${id}/temporary-password`, owner).expect(200);
      expect(resent.body.passwordEmailSent).toBe(true);
      expect(resent.body.staff.passwordEmailSent).toBe(true);
      expect((await userRow(id)).temp_password_email_sent).toBe(true);

      // Сотрудник сменил пароль: письма больше нет смысла помнить.
      await activateStaff(context, {
        id,
        email: 'nomail@example.com',
        phone: '',
        fullName: 'Анна',
        temporaryPassword: extractTemporaryPassword(context, 'nomail@example.com'),
        body: {},
      });
      const after = await context
        .http()
        .get(url(`/admin/staff/${id}`))
        .set(auth(owner));
      expect(after.body.staff).toMatchObject({ passwordEmailSent: null, passwordState: 'ACTIVE' });
    });

    it('перегенерация при отказе почты: 200, а не 502, пароль сменён, false сохранён', async () => {
      const created = await createStaffViaApi(context, owner);
      const before = (await userRow(created.id)).password_hash;
      context.mail.failDelivery();
      const response = await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(
        200,
      );
      expect(response.body.passwordEmailSent).toBe(false);
      const row = await userRow(created.id);
      expect(row.password_hash).not.toBe(before);
      expect(row.temp_password_email_sent).toBe(false);
      await login(created.email, created.temporaryPassword).expect(401);
    });
  });

  // --- статус пароля по часам сервера ---------------------------------------

  describe('статус пароля (passwordState)', () => {
    it('PENDING до срока, EXPIRED после, совпадает с ответом входа; ACTIVE после смены', async () => {
      const created = await createStaffViaApi(context, owner);
      const state = async () =>
        (
          await context
            .http()
            .get(url(`/admin/staff/${created.id}`))
            .set(auth(owner))
        ).body.staff;

      expect((await state()).passwordState).toBe('PENDING');
      await login(created.email, created.temporaryPassword).expect(200);

      await context.db.query(
        `UPDATE "users" SET "temp_password_expires_at" = now() - interval '1 second' WHERE "id" = $1`,
        [created.id],
      );
      expect(await state()).toMatchObject({ passwordState: 'EXPIRED', tempPasswordExpired: true });
      const expired = await login(created.email, created.temporaryPassword).expect(403);
      expect(expired.body.error.code).toBe('TEMP_PASSWORD_EXPIRED');

      await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(200);
      expect((await state()).passwordState).toBe('PENDING');
      await activateStaff(context, {
        ...created,
        temporaryPassword: extractTemporaryPassword(context, created.email),
      });
      expect(await state()).toMatchObject({
        passwordState: 'ACTIVE',
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
      });
    });
  });

  // --- новый временный пароль ----------------------------------------------

  describe('новый временный пароль (К-В)', () => {
    it('старый пароль не входит и не годится как текущий, сессии и ссылки погашены', async () => {
      const created = await createStaffViaApi(context, owner);
      const staff = await activateStaff(context, created);
      const session = await login(created.email, OWN_STAFF_PASSWORD).expect(200);
      const cookie = refreshCookie(session);
      // Ссылка восстановления в ящике и неиспользованная ссылка подтверждения.
      await context
        .http()
        .post(url('/auth/forgot-password'))
        .send({ email: created.email })
        .expect(202);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const resetToken = extractResetToken(context, created.email);
      await context.db.query(
        `INSERT INTO "verification_tokens" ("id","user_id","token_hash","expires_at","created_at")
         VALUES (gen_random_uuid(), $1, repeat('a', 64), now() + interval '1 day', now())`,
        [created.id],
      );

      const response = await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(
        200,
      );
      expect(response.body.passwordEmailSent).toBe(true);
      expect(JSON.stringify(response.body)).not.toMatch(/password_?hash/i);
      const fresh = extractTemporaryPassword(context, created.email);
      expect(lastPasswordEmail(context, created.email).type).toBe('STAFF_TEMP_PASSWORD');
      expect(JSON.stringify(response.body)).not.toContain(fresh);

      // Пароль, выбранный сотрудником, больше не входит.
      await login(created.email, OWN_STAFF_PASSWORD).expect(401);
      // Открытая вкладка упирается в смену пароля сразу (Р-4, Р-5).
      const blocked = await context.http().get(url('/admin/requests')).set(auth(staff)).expect(403);
      expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
      // Прежний пароль не годится как текущий.
      const wrong = await context
        .http()
        .post(url('/auth/change-password'))
        .set(auth(staff))
        .send({ currentPassword: OWN_STAFF_PASSWORD, newPassword: 'Another1pass' })
        .expect(422);
      expect(wrong.body.error.code).toBe('CURRENT_PASSWORD_WRONG');
      // Сессия не обновится.
      await context.http().post(url('/auth/refresh')).set('Cookie', cookie).expect(401);
      // Ссылка из письма восстановления не пережила новый пароль.
      const reset = await context
        .http()
        .post(url('/auth/reset-password'))
        .send({ token: resetToken, password: 'Hijack123' });
      expect(reset.status).toBe(409);
      const { rows } = await context.db.query(
        `SELECT 1 FROM "verification_tokens" WHERE "user_id" = $1 AND "used_at" IS NULL`,
        [created.id],
      );
      expect(rows).toHaveLength(0);

      const row = await userRow(created.id);
      expect(row.must_change_password).toBe(true);
      expect(row.temp_password_expires_at!.getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000);
      await login(created.email, fresh).expect(200);
    });

    it('две перегенерации подряд: два разных письма, действует последнее (К-В.5)', async () => {
      const created = await createStaffViaApi(context, owner);
      await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(200);
      const first = extractTemporaryPassword(context, created.email);
      await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(200);
      const second = extractTemporaryPassword(context, created.email);
      expect(second).not.toBe(first);
      expect(context.mail.all().filter((item) => item.type === 'STAFF_TEMP_PASSWORD')).toHaveLength(
        2,
      );
      await login(created.email, first).expect(401);
      await login(created.email, second).expect(200);
      expect(await staffActions('STAFF_PASSWORD_RESET')).toHaveLength(2);
      expect((await staffActions('STAFF_PASSWORD_RESET'))[0]!.details).toEqual({
        passwordEmailSent: true,
      });
    });

    it('себе 403, чужому владельцу 403, клиенту, удалённому, несуществующему 404 (К-В.6)', async () => {
      const other = await createSuperAdmin(context);
      const client = await createClient(context);
      const gone = await createStaffViaApi(context, owner);
      await context
        .http()
        .delete(url(`/admin/staff/${gone.id}`))
        .set(auth(owner))
        .expect(204);
      const expectCode = async (id: string, status: number, code: string) => {
        const response = await post(`/admin/staff/${id}/temporary-password`, owner);
        expect(response.status, id).toBe(status);
        expect(response.body.error.code, id).toBe(code);
      };
      await expectCode(owner.id, 403, 'SELF_ACTION_FORBIDDEN');
      await expectCode(other.id, 403, 'SUPER_ADMIN_PROTECTED');
      for (const id of [client.id, gone.id, MISSING]) await expectCode(id, 404, 'NOT_FOUND');
      expect(context.mail.all().filter((item) => item.type === 'STAFF_TEMP_PASSWORD')).toEqual([]);
    });
  });

  // --- правка ---------------------------------------------------------------

  describe('правка (К-Г)', () => {
    it('роль, пароль, id и неизвестные поля отвергаются 422, пустое тело 422 EMPTY (К-Г.1)', async () => {
      const created = await createStaffViaApi(context, owner);
      for (const extra of [
        { role: 'SUPER_ADMIN' },
        { password: 'Password1' },
        { id: MISSING },
        { locale: 'EN' },
      ]) {
        const response = await patch(`/admin/staff/${created.id}`, owner, {
          fullName: 'Новое Имя',
          ...extra,
        }).expect(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
        // Поле называется своим именем: сайт может подсветить, что именно лишнее.
        expect(response.body.error.details).toContainEqual({
          field: Object.keys(extra)[0],
          code: 'INVALID',
        });
      }
      const empty = await patch(`/admin/staff/${created.id}`, owner, {}).expect(422);
      expect(empty.body.error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: [{ field: 'body', code: 'EMPTY' }],
      });
      const row = await userRow(created.id);
      expect(row).toMatchObject({ full_name: 'Анна Петросян', role: 'ADMIN' });
      expect(await staffActions('STAFF_UPDATE')).toEqual([]);
    });

    it('смена почты: вход только по новой, сессии и ссылки погашены, пароль и флаг на месте (К-Г.3)', async () => {
      const created = await createStaffViaApi(context, owner);
      const staff = await activateStaff(context, created);
      const session = await login(created.email, OWN_STAFF_PASSWORD).expect(200);
      const before = await userRow(created.id);
      const lettersBefore = context.mail.all().length;

      const response = await patch(`/admin/staff/${created.id}`, owner, {
        email: 'New.Address@Example.com',
      }).expect(200);
      expect(response.body.staff.email).toBe('new.address@example.com');

      await login(created.email, OWN_STAFF_PASSWORD).expect(401);
      await login('new.address@example.com', OWN_STAFF_PASSWORD).expect(200);
      await context
        .http()
        .post(url('/auth/refresh'))
        .set('Cookie', refreshCookie(session))
        .expect(401);
      const after = await userRow(created.id);
      expect(after.password_hash).toBe(before.password_hash);
      expect(after.must_change_password).toBe(before.must_change_password);
      expect(after.email_verified_at).toEqual(before.email_verified_at);
      expect(context.mail.all()).toHaveLength(lettersBefore);
      // Открытый access-токен сотрудника работает: почта не про права.
      await context.http().get(url('/admin/requests')).set(auth(staff)).expect(200);
      expect((await staffActions('STAFF_UPDATE'))[0]!.details).toEqual({ fields: ['email'] });
    });

    it('смена имени и телефона сессий не трогает; журнал только с именами полей (К-Г.4, К-Г.7)', async () => {
      const created = await createStaffViaApi(context, owner);
      await activateStaff(context, created);
      const session = await login(created.email, OWN_STAFF_PASSWORD).expect(200);
      const phone = uniqueStaffPhone();
      await patch(`/admin/staff/${created.id}`, owner, {
        fullName: 'Анна Саргсян',
        phone,
        email: created.email,
      }).expect(200);
      await context
        .http()
        .post(url('/auth/refresh'))
        .set('Cookie', refreshCookie(session))
        .expect(200);
      const [row] = await staffActions('STAFF_UPDATE');
      expect(row!.details).toEqual({ fields: ['fullName', 'phone'] });
      const text = JSON.stringify(await staffActions());
      for (const value of ['Анна Саргсян', phone, created.email]) expect(text).not.toContain(value);
    });

    it('прежние значения не конфликт и не изменение: журнала нет (К-Г.2)', async () => {
      const created = await createStaffViaApi(context, owner);
      await patch(`/admin/staff/${created.id}`, owner, {
        fullName: created.fullName,
        email: created.email,
        phone: created.phone,
      }).expect(200);
      expect(await staffActions('STAFF_UPDATE')).toEqual([]);
    });

    it('занятые почта и телефон 409, телефон клиента допустим', async () => {
      const first = await createStaffViaApi(context, owner);
      const second = await createStaffViaApi(context, owner);
      const client = await createClient(context, { phone: '+37491777777' });
      const email = await patch(`/admin/staff/${second.id}`, owner, { email: client.email });
      expect(email.status).toBe(409);
      expect(email.body.error.code).toBe('EMAIL_ALREADY_REGISTERED');
      const phone = await patch(`/admin/staff/${second.id}`, owner, { phone: first.phone });
      expect(phone.status).toBe(409);
      expect(phone.body.error.code).toBe('PHONE_ALREADY_USED');
      await patch(`/admin/staff/${second.id}`, owner, { phone: '+37491777777' }).expect(200);
    });

    it('своя запись: имя и телефон можно, почту нельзя даже прежнюю (К-Г.5, К-Ж.1)', async () => {
      const own = await patch(`/admin/staff/${owner.id}`, owner, { email: owner.email }).expect(
        403,
      );
      expect(own.body.error.code).toBe('SELF_ACTION_FORBIDDEN');
      await patch(`/admin/staff/${owner.id}`, owner, {
        fullName: 'Владелец',
        phone: uniqueStaffPhone(),
      }).expect(200);
      expect((await userRow(owner.id)).full_name).toBe('Владелец');
    });

    it('чужой SUPER_ADMIN 403, клиент, удалённый, несуществующий 404 (К-Г.6)', async () => {
      const other = await createSuperAdmin(context);
      const client = await createClient(context);
      const response = await patch(`/admin/staff/${other.id}`, owner, { fullName: 'Захват' });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
      for (const id of [client.id, MISSING]) {
        const missing = await patch(`/admin/staff/${id}`, owner, { fullName: 'Кто-то' });
        expect(missing.status).toBe(404);
      }
    });
  });

  // --- роль -----------------------------------------------------------------

  describe('смена роли (К-Д)', () => {
    it('ADMIN для ADMIN: 200 changed false без журнала; прочие роли 422 (К-Д.1, К-Д.3, К-Д.4)', async () => {
      const created = await createStaffViaApi(context, owner);
      const same = await patch(`/admin/staff/${created.id}/role`, owner, { role: 'ADMIN' }).expect(
        200,
      );
      expect(same.body.changed).toBe(false);
      expect(same.body.staff.role).toBe('ADMIN');
      for (const role of ['SUPER_ADMIN', 'CLIENT', 'ESTIMATOR', 'nonsense']) {
        const response = await patch(`/admin/staff/${created.id}/role`, owner, { role });
        expect(response.status, role).toBe(422);
        expect(response.body.error.code, role).toBe('ROLE_NOT_ASSIGNABLE');
      }
      expect((await userRow(created.id)).role).toBe('ADMIN');
      expect(await staffActions('STAFF_ROLE_CHANGE')).toEqual([]);
    });

    it('свою роль нельзя, чужого владельца нельзя: прямыми вызовами API (К-Д.6)', async () => {
      const other = await createSuperAdmin(context);
      const own = await patch(`/admin/staff/${owner.id}/role`, owner, { role: 'ADMIN' });
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe('SELF_ACTION_FORBIDDEN');
      const foreign = await patch(`/admin/staff/${other.id}/role`, owner, { role: 'ADMIN' });
      expect(foreign.status).toBe(403);
      expect(foreign.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
      expect((await userRow(owner.id)).role).toBe('SUPER_ADMIN');
      expect((await userRow(other.id)).role).toBe('SUPER_ADMIN');
    });

    it('созданный ADMIN не может ничего в разделе, в том числе повысить себя (К-Ж.4)', async () => {
      const created = await createStaffViaApi(context, owner);
      const admin = await activateStaff(context, created);
      for (const call of [
        () => context.http().get(url('/admin/staff')).set(auth(admin)),
        () => patch(`/admin/staff/${admin.id}/role`, admin, { role: 'SUPER_ADMIN' }),
        () => patch(`/admin/staff/${admin.id}`, admin, { fullName: 'Я' }),
        () =>
          post('/admin/staff', admin, {
            fullName: 'Друг',
            email: 'friend@example.com',
            phone: uniqueStaffPhone(),
            role: 'ADMIN',
          }),
      ]) {
        const response = await call();
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('FORBIDDEN');
      }
      expect((await userRow(admin.id)).role).toBe('ADMIN');
    });
  });

  // --- удаление -------------------------------------------------------------

  describe('мягкое удаление (К-Е)', () => {
    it('обезличивание, имя и роль на месте, сессии и ссылки погашены (К-Е.2)', async () => {
      const created = await createStaffViaApi(context, owner, { fullName: 'Анна Удаляемая' });
      await activateStaff(context, created);
      const before = await userRow(created.id);

      await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner))
        .expect(204);

      const row = await userRow(created.id);
      expect(row).toMatchObject({
        full_name: 'Анна Удаляемая',
        role: 'ADMIN',
        email: `deleted-${created.id}@deleted.invalid`,
        phone: '+37400000000',
        address: 'deleted',
        must_change_password: false,
        temp_password_expires_at: null,
        temp_password_email_sent: null,
      });
      expect(row.deleted_at).not.toBeNull();
      expect(row.password_hash).not.toBe(before.password_hash);
      expect(row.password_hash).toMatch(/^\$2[aby]\$12\$/);
      const { rows } = await context.db.query(
        `SELECT 1 FROM "refresh_tokens" WHERE "user_id" = $1 AND "revoked_at" IS NULL`,
        [created.id],
      );
      expect(rows).toHaveLength(0);
      expect((await staffActions('STAFF_DELETE'))[0]).toMatchObject({
        target_id: created.id,
        actor_role: 'SUPER_ADMIN',
        details: { role: 'ADMIN' },
      });
    });

    it('история заявок не меняется ни на строку: статусы, сметы, сообщения, файлы, журнал (К-Е.7)', async () => {
      const created = await createStaffViaApi(context, owner, { fullName: 'Сотрудник Истории' });
      const staff = await activateStaff(context, created);
      const client = await createClient(context);
      const request = await context
        .http()
        .post(url('/requests'))
        .set(auth(client))
        .send({ address: ADDRESS })
        .expect(201);
      const requestId = request.body.id as string;

      await context
        .http()
        .patch(url(`/admin/requests/${requestId}/status`))
        .set(auth(staff))
        .send({ to: 'IN_PROGRESS' })
        .expect(200);
      await context
        .http()
        .post(url(`/admin/requests/${requestId}/quote`))
        .set(auth(staff))
        .field('totalAmount', '5000000')
        .attach('file', Buffer.from('%PDF-1.4 smeta'), {
          filename: 'smeta.pdf',
          contentType: 'application/pdf',
        })
        .expect(201);
      // Файл, загруженный сотрудником, во вложении сообщения.
      const upload = await context
        .http()
        .post(url('/files/upload-url'))
        .set(auth(staff))
        .send({ kind: 'DESIGN', originalName: 'plan.pdf', mime: 'application/pdf', size: 1024 })
        .expect(201);
      const fileId = upload.body.fileId as string;
      const { rows: keyRows } = await context.db.query<{ storage_key: string }>(
        'SELECT "storage_key" FROM "files" WHERE "id" = $1',
        [fileId],
      );
      context.storage.completeUpload(
        keyRows[0]!.storage_key,
        Buffer.alloc(1024, 1),
        'application/pdf',
      );
      await context
        .http()
        .post(url(`/files/${fileId}/confirm`))
        .set(auth(staff))
        .expect(200);
      await context
        .http()
        .post(url(`/requests/${requestId}/comments`))
        .set(auth(staff))
        .send({ text: 'Смета готова, план во вложении', fileIds: [fileId] })
        .expect(201);
      await context
        .http()
        .post(url('/admin/requests/bulk/archive'))
        .set(auth(staff))
        .send({ ids: [requestId] })
        .expect(200);

      const snapshot = async () => {
        const result: Record<string, unknown[]> = {};
        for (const table of [
          'requests',
          'status_log',
          'quotes',
          'comments',
          'comment_files',
          'files',
          'admin_actions',
          'rate_versions',
        ]) {
          const { rows } = await context.db.query(`SELECT * FROM "${table}" ORDER BY 1`);
          result[table] = rows;
        }
        return result;
      };
      const before = await snapshot();
      expect(
        before.status_log!.some((row) => (row as { actor_id: string }).actor_id === staff.id),
      ).toBe(true);
      expect(before.files!.some((row) => (row as { user_id: string }).user_id === staff.id)).toBe(
        true,
      );

      await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner))
        .expect(204);

      const after = await snapshot();
      // Журнал получает ровно одну новую строку STAFF_DELETE, прежние не тронуты.
      const newActions = after.admin_actions!.filter(
        (row) =>
          !before.admin_actions!.some(
            (old) => (old as { id: string }).id === (row as { id: string }).id,
          ),
      );
      expect(newActions).toHaveLength(1);
      expect(newActions[0]).toMatchObject({ action: 'STAFF_DELETE' });
      after.admin_actions = after.admin_actions!.filter((row) => !newActions.includes(row));
      expect(after).toEqual(before);

      // Сотрудник в карточке заявки видит имя автора и пометку «удалён» (К-Е.5).
      const card = await context
        .http()
        .get(url(`/admin/requests/${requestId}`))
        .set(auth(owner))
        .expect(200);
      const entry = (
        card.body.statusLog as Array<{ actorId: string; actorName: string; actorDeleted: boolean }>
      ).find((item) => item.actorId === staff.id)!;
      expect(entry).toMatchObject({ actorName: 'Сотрудник Истории', actorDeleted: true });
      // Клиент автора не видит, как и раньше.
      const own = await context
        .http()
        .get(url(`/requests/${requestId}`))
        .set(auth(client))
        .expect(200);
      for (const item of own.body.statusLog as Array<{
        actorName: unknown;
        actorDeleted: unknown;
      }>) {
        expect(item).toMatchObject({ actorName: null, actorDeleted: false });
      }
    });

    it('удалённый не входит, не обновляет сессию, восстановление 202 без письма, токен 401 (К-Е.4, К-Е.12)', async () => {
      const created = await createStaffViaApi(context, owner);
      const staff = await activateStaff(context, created);
      const session = await login(created.email, OWN_STAFF_PASSWORD).expect(200);

      await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner))
        .expect(204);

      const byOld = await login(created.email, OWN_STAFF_PASSWORD).expect(401);
      expect(byOld.body.error.code).toBe('INVALID_CREDENTIALS');
      await login(`deleted-${created.id}@deleted.invalid`, OWN_STAFF_PASSWORD).expect(401);
      const refresh = await context
        .http()
        .post(url('/auth/refresh'))
        .set('Cookie', refreshCookie(session))
        .expect(401);
      expect(refresh.body.error.code).toBe('REFRESH_INVALID');
      const letters = context.mail.all().length;
      await context
        .http()
        .post(url('/auth/forgot-password'))
        .send({ email: created.email })
        .expect(202);
      await context
        .http()
        .post(url('/auth/forgot-password'))
        .send({ email: `deleted-${created.id}@deleted.invalid` })
        .expect(202);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(context.mail.all()).toHaveLength(letters);
      const live = await context.http().get(url('/admin/requests')).set(auth(staff)).expect(401);
      expect(live.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('почта и телефон свободны сразу, повторное удаление 404, в списке нет (К-Е.3, К-Е.9, К-Е.10, К-Е.11)', async () => {
      const created = await createStaffViaApi(context, owner);
      await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner))
        .expect(204);
      const again = await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner));
      expect(again.status).toBe(404);
      const list = await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200);
      expect((list.body.items as Array<{ id: string }>).map((item) => item.id)).not.toContain(
        created.id,
      );
      const reborn = await createStaffViaApi(context, owner, {
        email: created.email,
        phone: created.phone,
      });
      expect(reborn.id).not.toBe(created.id);
    });

    it('себя 403, владельца 403, клиента и несуществующего 404 (К-Е.8, К-Ж.1, К-Ж.2)', async () => {
      const other = await createSuperAdmin(context);
      const client = await createClient(context);
      const del = (id: string) =>
        context
          .http()
          .delete(url(`/admin/staff/${id}`))
          .set(auth(owner));
      const self = await del(owner.id);
      expect([self.status, self.body.error.code]).toEqual([403, 'SELF_ACTION_FORBIDDEN']);
      const foreign = await del(other.id);
      expect([foreign.status, foreign.body.error.code]).toEqual([403, 'SUPER_ADMIN_PROTECTED']);
      for (const id of [client.id, MISSING]) expect((await del(id)).status).toBe(404);
      expect((await userRow(owner.id)).deleted_at).toBeNull();
      expect((await userRow(other.id)).deleted_at).toBeNull();
      expect((await userRow(client.id)).deleted_at).toBeNull();
    });

    it('два владельца одновременно удаляют и понижают друг друга: все 403, оба на месте (К-Ж.3)', async () => {
      const other = await createSuperAdmin(context);
      const responses = await Promise.all([
        context
          .http()
          .delete(url(`/admin/staff/${other.id}`))
          .set(auth(owner)),
        context
          .http()
          .delete(url(`/admin/staff/${owner.id}`))
          .set(auth(other)),
        patch(`/admin/staff/${other.id}/role`, owner, { role: 'ADMIN' }),
        patch(`/admin/staff/${owner.id}/role`, other, { role: 'ADMIN' }),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('SUPER_ADMIN_PROTECTED');
      }
      const { rows } = await context.db.query(
        `SELECT 1 FROM "users" WHERE "role" = 'SUPER_ADMIN' AND "deleted_at" IS NULL`,
      );
      expect(rows).toHaveLength(2);
    });
  });

  // --- обсуждение и журнал сотрудника ---------------------------------------

  describe('что видят клиент и журнал', () => {
    it('клиент видит сообщение владельца от «Администратора», сотрудник фактическую роль (К-З.8)', async () => {
      const client = await createClient(context);
      const request = await context
        .http()
        .post(url('/requests'))
        .set(auth(client))
        .send({ address: ADDRESS })
        .expect(201);
      const requestId = request.body.id as string;
      await post(`/requests/${requestId}/comments`, owner, { text: 'Здравствуйте' }).expect(201);

      const forClient = await context
        .http()
        .get(url(`/requests/${requestId}`))
        .set(auth(client))
        .expect(200);
      expect(forClient.body.comments[0].author.role).toBe('ADMIN');
      const forStaff = await context
        .http()
        .get(url(`/admin/requests/${requestId}`))
        .set(auth(owner))
        .expect(200);
      expect(forStaff.body.comments[0].author.role).toBe('SUPER_ADMIN');
      const { rows } = await context.db.query<{ author_role: string }>(
        'SELECT "author_role" FROM "comments"',
      );
      expect(rows).toEqual([{ author_role: 'SUPER_ADMIN' }]);
    });

    it('действия созданного ADMIN пишутся с его id и ролью ADMIN (К-З.7)', async () => {
      const admin = await activateStaff(context, await createStaffViaApi(context, owner));
      const client = await createClient(context);
      const request = await context
        .http()
        .post(url('/requests'))
        .set(auth(client))
        .send({ address: ADDRESS })
        .expect(201);
      await post('/admin/requests/bulk/archive', admin, { ids: [request.body.id] }).expect(200);
      const { rows } = await context.db.query(
        `SELECT "actor_id","actor_role" FROM "admin_actions" WHERE "action" = 'REQUEST_ARCHIVE'`,
      );
      expect(rows).toEqual([{ actor_id: admin.id, actor_role: 'ADMIN' }]);
    });

    it('журнал раздела: по строке на действие, без имени, почты, телефона и пароля', async () => {
      const created = await createStaffViaApi(context, owner, { fullName: 'Секретное Имя' });
      await patch(`/admin/staff/${created.id}`, owner, { fullName: 'Другое Имя' }).expect(200);
      await post(`/admin/staff/${created.id}/temporary-password`, owner).expect(200);
      const fresh = extractTemporaryPassword(context, created.email);
      await context
        .http()
        .delete(url(`/admin/staff/${created.id}`))
        .set(auth(owner))
        .expect(204);

      const rows = await staffActions();
      expect(rows.map((row) => row.action)).toEqual([
        'STAFF_CREATE',
        'STAFF_UPDATE',
        'STAFF_PASSWORD_RESET',
        'STAFF_DELETE',
      ]);
      const text = JSON.stringify(rows);
      for (const secret of [
        'Секретное Имя',
        'Другое Имя',
        created.email,
        created.phone,
        created.temporaryPassword,
        fresh,
      ]) {
        expect(text).not.toContain(secret);
      }
    });
  });
});

/**
 * К-Д.2: список ролей это одна серверная константа. Подмена на
 * ['ADMIN', 'ESTIMATOR'] доказывает смену роли в обе стороны без правки
 * кода раздела.
 */
describe.skipIf(!DATABASE_AVAILABLE)('смена роли при двух допустимых ролях', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({
      overrides: [{ token: ASSIGNABLE_ROLES, value: [UserRole.ADMIN, UserRole.ESTIMATOR] }],
    });
  });
  afterAll(async () => {
    await context.close();
  });

  it('ADMIN в ESTIMATOR и обратно: журнал «было, стало», сессии отозваны, понижение рвёт токен', async () => {
    await context.reset();
    const owner = await createSuperAdmin(context);
    const list = await context.http().get(url('/admin/staff')).set(auth(owner)).expect(200);
    expect(list.body.assignableRoles).toEqual(['ADMIN', 'ESTIMATOR']);

    const created = await createStaffViaApi(context, owner);
    const staff = await activateStaff(context, created);
    const session = await context
      .http()
      .post(url('/auth/login'))
      .send({ email: created.email, password: OWN_STAFF_PASSWORD })
      .expect(200);

    const down = await context
      .http()
      .patch(url(`/admin/staff/${created.id}/role`))
      .set(auth(owner))
      .send({ role: 'ESTIMATOR' })
      .expect(200);
    expect(down.body).toMatchObject({ changed: true, staff: { role: 'ESTIMATOR' } });
    // Понижение: живой токен ADMIN больше не проходит (Р-5), refresh отозван.
    await context.http().get(url('/admin/requests')).set(auth(staff)).expect(401);
    await context
      .http()
      .post(url('/auth/refresh'))
      .set('Cookie', refreshCookie(session))
      .expect(401);

    const up = await context
      .http()
      .patch(url(`/admin/staff/${created.id}/role`))
      .set(auth(owner))
      .send({ role: 'ADMIN' })
      .expect(200);
    expect(up.body).toMatchObject({ changed: true, staff: { role: 'ADMIN' } });

    const { rows } = await context.db.query<{ details: unknown; actor_role: string }>(
      `SELECT "details","actor_role" FROM "admin_actions" WHERE "action" = 'STAFF_ROLE_CHANGE'
        ORDER BY "created_at"`,
    );
    expect(rows).toEqual([
      { details: { from: 'ADMIN', to: 'ESTIMATOR' }, actor_role: 'SUPER_ADMIN' },
      { details: { from: 'ESTIMATOR', to: 'ADMIN' }, actor_role: 'SUPER_ADMIN' },
    ]);
  });
});
