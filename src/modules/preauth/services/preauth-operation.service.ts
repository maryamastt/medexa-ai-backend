import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { OperationStatus } from '../../../common/contracts/api-objects';
import { normalizeOperationPhase } from '../../../common/contracts/api-objects';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  completedOperation,
  queuedOperation,
  runningOperation,
} from '../domain/operation-status';

export interface PreauthOperationLookup {
  operation: OperationStatus;
  result?: Record<string, unknown>;
  error?: { message: string; code?: string };
}

interface MemoryRow {
  tenantId: string;
  serviceOrderId: string;
  operation: OperationStatus;
  result?: Record<string, unknown>;
  error?: { message: string; code?: string };
  expiresAt: number;
}

const TTL_MS = 60 * 60 * 1000;

@Injectable()
export class PreauthOperationService {
  private readonly logger = new Logger(PreauthOperationService.name);
  private readonly memory = new Map<string, MemoryRow>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async find(
    tenantId: string,
    operationId: string,
  ): Promise<PreauthOperationLookup | null> {
    if (this.prisma?.enabled) {
      const row = await this.prisma.db.preauthOperation.findFirst({
        where: { tenantId, operationId },
      });
      if (!row) return null;
      return {
        operation: this.toStatus(row),
        result: (row.resultJson ?? undefined) as Record<string, unknown> | undefined,
        error: (row.errorJson ?? undefined) as { message: string; code?: string } | undefined,
      };
    }
    this.pruneMemory();
    const row = this.memory.get(operationId);
    if (!row || row.tenantId !== tenantId) return null;
    return {
      operation: row.operation,
      result: row.result,
      error: row.error,
    };
  }

  async createQueued(input: {
    tenantId: string;
    operationId: string;
    serviceOrderId: string;
    command: string;
    idempotencyKey?: string | null;
    startedAt: Date;
  }): Promise<OperationStatus> {
    const operation = queuedOperation({
      operationId: input.operationId,
      startedAt: input.startedAt,
      message: `${input.command} queued`,
    });
    if (this.prisma?.enabled) {
      await this.prisma.db.preauthOperation.create({
        data: {
          tenantId: input.tenantId,
          operationId: input.operationId,
          serviceOrderId: input.serviceOrderId,
          command: input.command,
          phase: 'PENDING',
          idempotencyKey: input.idempotencyKey ?? null,
          startedAt: input.startedAt,
        },
      });
      return operation;
    }
    this.memory.set(input.operationId, {
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
      operation,
      expiresAt: Date.now() + TTL_MS,
    });
    return operation;
  }

  async markRunning(
    tenantId: string,
    operationId: string,
    startedAt: Date,
  ): Promise<void> {
    if (this.prisma?.enabled) {
      await this.prisma.db.preauthOperation.updateMany({
        /*
          Both spellings of the accepted-but-not-started phase. A row inserted by
          an instance still running the previous build during a rolling deploy
          holds 'QUEUED'; narrowing to 'PENDING' alone would leave it stuck in
          that phase forever, because nothing else ever transitions it.
        */
        where: { tenantId, operationId, phase: { in: ['PENDING', 'QUEUED'] } },
        data: { phase: 'RUNNING', updatedAt: new Date() },
      });
      return;
    }
    const row = this.memory.get(operationId);
    if (row) {
      row.operation = runningOperation({ operationId, startedAt });
    }
  }

  async markSucceeded(input: {
    tenantId: string;
    operationId: string;
    startedAt: Date;
    result: Record<string, unknown>;
  }): Promise<OperationStatus> {
    const completedAt = new Date();
    const operation = completedOperation({
      operationId: input.operationId,
      startedAt: input.startedAt,
      completedAt,
      phase: 'SUCCEEDED',
    });
    if (this.prisma?.enabled) {
      await this.prisma.db.preauthOperation.updateMany({
        where: { tenantId: input.tenantId, operationId: input.operationId },
        data: {
          phase: 'SUCCEEDED',
          resultJson: input.result as object,
          completedAt,
          updatedAt: completedAt,
        },
      });
      return operation;
    }
    const row = this.memory.get(input.operationId);
    if (row) {
      row.operation = operation;
      row.result = input.result;
      row.expiresAt = Date.now() + TTL_MS;
    }
    return operation;
  }

  async markFailed(input: {
    tenantId: string;
    operationId: string;
    startedAt: Date;
    message: string;
    code?: string;
  }): Promise<OperationStatus> {
    const completedAt = new Date();
    const operation = completedOperation({
      operationId: input.operationId,
      startedAt: input.startedAt,
      completedAt,
      phase: 'FAILED',
      message: input.message,
      errorCode: input.code,
    });
    const error = { message: input.message, code: input.code };
    if (this.prisma?.enabled) {
      await this.prisma.db.preauthOperation.updateMany({
        where: { tenantId: input.tenantId, operationId: input.operationId },
        data: {
          phase: 'FAILED',
          errorJson: error as object,
          completedAt,
          updatedAt: completedAt,
        },
      });
      return operation;
    }
    const row = this.memory.get(input.operationId);
    if (row) {
      row.operation = operation;
      row.error = error;
      row.expiresAt = Date.now() + TTL_MS;
    }
    return operation;
  }

  /** Persist a terminal operation synchronously (dry-run / legacy path). */
  putTerminal(input: {
    tenantId: string;
    operationId: string;
    serviceOrderId: string;
    command: string;
    operation: OperationStatus;
    result?: Record<string, unknown>;
    error?: { message: string; code?: string };
    idempotencyKey?: string | null;
  }): void {
    if (this.prisma?.enabled) {
      void this.prisma.db.preauthOperation
        .upsert({
          where: {
            tenantId_operationId: {
              tenantId: input.tenantId,
              operationId: input.operationId,
            },
          },
          create: {
            id: randomUUID(),
            tenantId: input.tenantId,
            operationId: input.operationId,
            serviceOrderId: input.serviceOrderId,
            command: input.command,
            phase: input.operation.phase,
            idempotencyKey: input.idempotencyKey ?? null,
            resultJson: toJsonField(input.result),
            errorJson: toJsonField(input.error),
            startedAt: new Date(input.operation.startedAt),
            completedAt: input.operation.completedAt
              ? new Date(input.operation.completedAt)
              : new Date(),
          },
          update: {
            phase: input.operation.phase,
            resultJson: toJsonField(input.result),
            errorJson: toJsonField(input.error),
            completedAt: input.operation.completedAt
              ? new Date(input.operation.completedAt)
              : new Date(),
            updatedAt: new Date(),
          },
        })
        .catch((err) => {
          this.logger.warn(`Failed to persist terminal operation ${input.operationId}: ${err}`);
        });
      return;
    }
    this.memory.set(input.operationId, {
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
      operation: input.operation,
      result: input.result,
      error: input.error,
      expiresAt: Date.now() + TTL_MS,
    });
  }

  private toStatus(row: {
    operationId: string;
    phase: string;
    startedAt: Date;
    completedAt: Date | null;
    updatedAt: Date;
  }): OperationStatus {
    // Fold the deprecated 'QUEUED' spelling on read (API Spec §3.10).
    const phase = normalizeOperationPhase(row.phase);
    if (phase === 'PENDING') {
      return queuedOperation({ operationId: row.operationId, startedAt: row.startedAt });
    }
    if (phase === 'RUNNING') {
      return runningOperation({ operationId: row.operationId, startedAt: row.startedAt });
    }
    return completedOperation({
      operationId: row.operationId,
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? row.updatedAt,
      phase: phase === 'FAILED' ? 'FAILED' : 'SUCCEEDED',
    });
  }

  private pruneMemory(): void {
    const now = Date.now();
    for (const [key, value] of this.memory) {
      if (value.expiresAt <= now) this.memory.delete(key);
    }
  }
}

function toJsonField(
  value: Record<string, unknown> | { message: string; code?: string } | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}
