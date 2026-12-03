import { Injectable } from '@nestjs/common';
import { PrismaService } from '@common/prisma/prisma.service';
import type { Prisma } from '@db';
import type { AuditEntry } from './public';

/** Приватный репозиторий модуля audit. Владеет таблицей admin_actions. */
@Injectable()
export class AuditRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(entry: AuditEntry): Promise<void> {
    await this.prisma.adminAction.create({
      data: {
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        targetNumber: entry.targetNumber ?? null,
        operationId: entry.operationId,
        operationSize: entry.operationSize,
        ...(entry.details ? { details: entry.details as Prisma.InputJsonValue } : {}),
      },
    });
  }
}
