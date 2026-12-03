/**
 * Сид: базовая ставка 60 000 AMD с коэффициентами из README и владелец
 * (SUPER_ADMIN) из переменных окружения, если базы ещё нет.
 *
 * Идемпотентен: повторный запуск не создаёт вторую активную версию ставок,
 * не дублирует владельца и НЕ меняет роль ни одной существующей учётной
 * записи (правила в seed-owner.ts).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { DEFAULT_RATE_VALUES } from '../src/modules/pricing/pricing.service';
import { loadEnvFile } from './load-env';
import { ensureOwner } from './seed-owner';

async function main(): Promise<void> {
  loadEnvFile();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL не задан');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

  try {
    // --- владелец ----------------------------------------------------------
    const owner = await ensureOwner(prisma, process.env);
    console.warn(`владелец: ${owner.message}`);

    // --- ставки ------------------------------------------------------------
    const active = await prisma.rateVersion.findFirst({ where: { isActive: true } });
    if (active) {
      console.warn(`активная версия ставок уже есть: ${active.id}`);
    } else {
      const version = await prisma.rateVersion.create({
        data: {
          createdById: owner.ownerId,
          note: 'Начальный набор: база 60 000 AMD/м², коэффициенты из README',
          isActive: true,
          rates: {
            create: Object.entries(DEFAULT_RATE_VALUES).map(([key, value]) => ({ key, value })),
          },
        },
      });
      console.warn(`создана версия ставок ${version.id} (база 60 000 AMD)`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
