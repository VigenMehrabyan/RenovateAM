/**
 * Локальная разработка: три учётные записи для проверки раздела «Сотрудники»
 * и обязательной смены пароля (docs/requirements/2026-12-admin-users-plan.md).
 *
 *   SUPER_ADMIN  owner@renovateam.local   OwnerPassw0rd
 *   ADMIN        admin@renovateam.local   AdminPassw0rd
 *   ADMIN        temp@renovateam.local    TempPassw0rd   (временный, 72 часа)
 *
 * Зачем скрипт. Канал писем `memory` тело писем с паролем в лог не пишет
 * (К-Б.2), поэтому пароль из письма, созданного через сайт, вне тестов не
 * достать. Здесь временный пароль задаётся известным, а состояние учётной
 * записи то же, что после создания через раздел: флаг смены, срок, исход письма.
 *
 * Повторный запуск возвращает три записи в исходное состояние (пароли, флаг,
 * срок, удаление). Работает только с базой на localhost: на чужой базе
 * скрипт отказывается запускаться.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import { PrismaClient } from '../src/generated/prisma/client';
import { loadEnvFile } from './load-env';

const TTL_MS = 72 * 60 * 60 * 1000;

const ACCOUNTS = [
  {
    email: 'owner@renovateam.local',
    password: 'OwnerPassw0rd',
    fullName: 'Владелец Локальный',
    phone: '+37410000101',
    role: 'SUPER_ADMIN',
    temporary: false,
  },
  {
    email: 'admin@renovateam.local',
    password: 'AdminPassw0rd',
    fullName: 'Администратор Локальный',
    phone: '+37410000102',
    role: 'ADMIN',
    temporary: false,
  },
  {
    email: 'temp@renovateam.local',
    password: 'TempPassw0rd',
    fullName: 'Сотрудник С Временным',
    phone: '+37410000103',
    role: 'ADMIN',
    temporary: true,
  },
] as const;

async function main(): Promise<void> {
  loadEnvFile();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL не задан');
  const host = new URL(connectionString).hostname;
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`dev-staff работает только с локальной базой, а не с ${host}`);
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const owner = await upsert(prisma, ACCOUNTS[0], null);
    for (const account of ACCOUNTS.slice(1)) await upsert(prisma, account, owner);
    for (const account of ACCOUNTS) {
      console.warn(
        `${account.role.padEnd(11)} ${account.email.padEnd(26)} ${account.password}` +
          (account.temporary
            ? '  (временный, до смены открыты только /auth/me и смена пароля)'
            : ''),
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function upsert(
  prisma: PrismaClient,
  account: (typeof ACCOUNTS)[number],
  createdById: string | null,
): Promise<string> {
  const now = new Date();
  const data = {
    fullName: account.fullName,
    phone: account.phone,
    passwordHash: await bcrypt.hash(account.password, 12),
    role: account.role,
    deletedAt: null,
    mustChangePassword: account.temporary,
    tempPasswordExpiresAt: account.temporary ? new Date(now.getTime() + TTL_MS) : null,
    tempPasswordEmailSent: account.temporary ? true : null,
    createdById,
  };
  const user = await prisma.user.upsert({
    where: { email: account.email },
    update: data,
    create: {
      ...data,
      email: account.email,
      address: 'Yerevan',
      locale: 'RU',
      emailVerifiedAt: now,
    },
  });
  // Сессии прежних запусков гаснут: новый пароль, новые сессии.
  await prisma.refreshToken.updateMany({
    where: { userId: user.id, revokedAt: null },
    data: { revokedAt: now },
  });
  return user.id;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
