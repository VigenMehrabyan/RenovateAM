import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { ensureOwner, type OwnerSeedEnv } from '../prisma/seed-owner';
import {
  DATABASE_AVAILABLE,
  createClient,
  createStaff,
  createTestContext,
  type TestContext,
} from './harness';
import { UserRole } from '../src/generated/prisma/enums';

/**
 * Сид не понижает и не плодит владельцев (К-Ж.5, план Р-8). Сид идёт при
 * каждом деплое, поэтому любой из этих случаев в бою значил бы потерю
 * доступа владельцем или второй вход с паролем из переменной.
 */
describe.skipIf(!DATABASE_AVAILABLE)('сид владельца (prisma/seed-owner.ts)', () => {
  let context: TestContext;
  let prisma: PrismaClient;
  const env: OwnerSeedEnv = {
    SEED_ADMIN_EMAIL: 'Owner@RenovateAM.am',
    SEED_ADMIN_PASSWORD: 'SeedPassw0rd',
    SEED_ADMIN_NAME: 'Владелец',
    SEED_ADMIN_PHONE: '+37410000000',
  };

  beforeAll(async () => {
    context = await createTestContext();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
    });
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await context.close();
  });
  beforeEach(async () => {
    await context.reset();
  });

  async function roles(): Promise<Array<{ email: string; role: string }>> {
    const { rows } = await context.db.query<{ email: string; role: string }>(
      `SELECT "email","role" FROM "users" ORDER BY "created_at"`,
    );
    return rows;
  }

  it('пустая база: создаёт SUPER_ADMIN; повтор ничего не меняет', async () => {
    const first = await ensureOwner(prisma, env);
    expect(first.action).toBe('created');
    expect(await roles()).toEqual([{ email: 'owner@renovateam.am', role: 'SUPER_ADMIN' }]);

    const second = await ensureOwner(prisma, env);
    expect(second).toMatchObject({ action: 'kept', ownerId: first.ownerId });
    expect(await roles()).toEqual([{ email: 'owner@renovateam.am', role: 'SUPER_ADMIN' }]);
  });

  it('владелец SUPER_ADMIN с почтой из переменной: роль не понижается до ADMIN', async () => {
    await ensureOwner(prisma, env);
    await ensureOwner(prisma, { ...env, SEED_ADMIN_PASSWORD: 'Другой1пароль' });
    expect(await roles()).toEqual([{ email: 'owner@renovateam.am', role: 'SUPER_ADMIN' }]);
  });

  it('первая выкатка: владелец ещё ADMIN с другой почтой, сид никого не создаёт', async () => {
    const admin = await createStaff(context, UserRole.ADMIN);
    const result = await ensureOwner(prisma, env);
    expect(result).toMatchObject({ action: 'kept', ownerId: admin.id });
    expect(await roles()).toEqual([{ email: admin.email, role: 'ADMIN' }]);
  });

  it('ADMIN с почтой из переменной остаётся ADMIN, даже если рядом есть SUPER_ADMIN', async () => {
    const owner = await createStaff(context, UserRole.SUPER_ADMIN);
    await context.db.query(
      `INSERT INTO "users" ("id","full_name","email","phone","address","password_hash","role","locale","created_at","updated_at")
       VALUES (gen_random_uuid(),'Админ','owner@renovateam.am','+37410000001','Yerevan','x','ADMIN','RU',now(),now())`,
    );
    const result = await ensureOwner(prisma, env);
    expect(result.ownerId).toBe(owner.id);
    const { rows } = await context.db.query(
      `SELECT "role" FROM "users" WHERE "email" = 'owner@renovateam.am'`,
    );
    expect(rows).toEqual([{ role: 'ADMIN' }]);
  });

  it('почта из переменной у клиента: клиент не повышается, владелец не создаётся', async () => {
    const client = await createClient(context);
    await context.db.query(`UPDATE "users" SET "email" = 'owner@renovateam.am' WHERE "id" = $1`, [
      client.id,
    ]);
    const result = await ensureOwner(prisma, env);
    expect(result).toMatchObject({ action: 'kept', ownerId: null });
    expect(await roles()).toEqual([{ email: 'owner@renovateam.am', role: 'CLIENT' }]);
  });

  it('только удалённые сотрудники: владелец создаётся заново', async () => {
    const gone = await createStaff(context, UserRole.ADMIN);
    await context.db.query(`UPDATE "users" SET "deleted_at" = now() WHERE "id" = $1`, [gone.id]);
    const result = await ensureOwner(prisma, env);
    expect(result.action).toBe('created');
  });

  it('без пароля в переменной и без владельца: явная ошибка, а не пустой пароль', async () => {
    await expect(ensureOwner(prisma, { SEED_ADMIN_EMAIL: 'x@example.com' })).rejects.toThrow(
      'SEED_ADMIN_PASSWORD',
    );
    // Владелец есть: пароль не нужен, сид ничего не делает.
    await createStaff(context, UserRole.SUPER_ADMIN);
    await expect(ensureOwner(prisma, {})).resolves.toMatchObject({ action: 'kept' });
  });
});
