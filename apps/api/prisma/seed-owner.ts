/**
 * Владелец из переменных SEED_ADMIN_* (docs/requirements/2026-12-admin-users-plan.md, Р-8; К-Ж.5).
 *
 * Сид идёт при каждом деплое (preDeployCommand), поэтому правила жёсткие:
 *  * роль существующих учётных записей НИКОГДА не меняется. Прежний
 *    `upsert ... update: { role: 'ADMIN' }` понизил бы владельца из SUPER_ADMIN
 *    при первом же деплое после назначения;
 *  * SUPER_ADMIN создаётся, только если в базе нет ни одного неудалённого
 *    SUPER_ADMIN и ни одного неудалённого ADMIN. Именно так: при первой
 *    выкатке владелец ещё ADMIN, и проверка «нет супер-админа» создала бы
 *    второго пользователя с паролем из переменной, если почта владельца
 *    отличается от SEED_ADMIN_EMAIL.
 */
import * as bcrypt from 'bcryptjs';
import type { PrismaClient } from '../src/generated/prisma/client';

export interface OwnerSeedEnv {
  SEED_ADMIN_EMAIL?: string;
  SEED_ADMIN_PASSWORD?: string;
  SEED_ADMIN_NAME?: string;
  SEED_ADMIN_PHONE?: string;
}

export interface OwnerSeedResult {
  /** Что сделал сид: создал владельца или оставил базу как есть. */
  action: 'created' | 'kept';
  /** Владелец для `rate_versions.created_by`: SUPER_ADMIN, иначе ADMIN, иначе null. */
  ownerId: string | null;
  /** Строка для лога деплоя. Пароля в ней нет. */
  message: string;
}

export async function ensureOwner(
  prisma: PrismaClient,
  env: OwnerSeedEnv,
): Promise<OwnerSeedResult> {
  const existingOwner = await findOwner(prisma);
  if (existingOwner) {
    return {
      action: 'kept',
      ownerId: existingOwner.id,
      message: `владелец уже есть (${existingOwner.role}), роли не менялись`,
    };
  }

  const email = (env.SEED_ADMIN_EMAIL ?? 'admin@renovateam.am').toLowerCase();
  const sameEmail = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (sameEmail) {
    // Адрес занят учётной записью без прав (клиентом или удалённым): роль ей
    // сид не назначает. Назначение роли только SQL по docs/OPERATIONS.md.
    return {
      action: 'kept',
      ownerId: null,
      message: `${email} уже занят учётной записью без прав администратора, роль не меняется`,
    };
  }

  const password = env.SEED_ADMIN_PASSWORD;
  if (!password) throw new Error('SEED_ADMIN_PASSWORD не задан, а владельца в базе нет');

  const created = await prisma.user.create({
    data: {
      email,
      fullName: env.SEED_ADMIN_NAME ?? 'RenovateAM Admin',
      phone: env.SEED_ADMIN_PHONE ?? '+37410000000',
      address: 'Yerevan',
      passwordHash: await bcrypt.hash(password, 12),
      role: 'SUPER_ADMIN',
      locale: 'RU',
      emailVerifiedAt: new Date(),
    },
  });
  return { action: 'created', ownerId: created.id, message: `создан владелец ${created.email}` };
}

/** Неудалённый SUPER_ADMIN, иначе неудалённый ADMIN, самый ранний. */
async function findOwner(prisma: PrismaClient): Promise<{ id: string; role: string } | null> {
  for (const role of ['SUPER_ADMIN', 'ADMIN'] as const) {
    const found = await prisma.user.findFirst({
      where: { role, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, role: true },
    });
    if (found) return found;
  }
  return null;
}
