import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { foldHistoryEvents, type HistoryEvent } from '../domain/assessment-history';

export type HistoryEventType =
  | 'preauth.assessed'
  | 'preauth.reassessed'
  | 'preauth.pending_review'
  | 'preauth.reviewed'
  | 'preauth.submitted'
  | 'preauth.decided'
  | 'preauth.narrative.persisted'
  | 'preauth.review.sla_breached';

@Injectable()
export class AssessmentHistoryService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async append(input: {
    tenantId: string;
    authorizationRequestId: string;
    serviceOrderId: string;
    eventType: HistoryEventType | string;
    version: number;
    actor: string;
    payload: Record<string, unknown>;
    correlationId?: string;
    rulesetHash?: string;
    promptHash?: string;
  }): Promise<void> {
    if (!this.prisma?.enabled) return;
    await this.prisma.db.authorizationRequestHistory.create({
      data: {
        tenantId: input.tenantId,
        authorizationRequestId: input.authorizationRequestId,
        serviceOrderId: input.serviceOrderId,
        eventType: input.eventType,
        version: input.version,
        actor: input.actor,
        correlationId: input.correlationId ?? randomUUID(),
        rulesetHash: input.rulesetHash ?? null,
        promptHash: input.promptHash ?? null,
        payload: input.payload as object,
      },
    });
  }

  async listByOrder(tenantId: string, serviceOrderId: string): Promise<HistoryEvent[]> {
    if (!this.prisma?.enabled) return [];
    const rows = await this.prisma.db.authorizationRequestHistory.findMany({
      where: { tenantId, serviceOrderId },
      orderBy: [{ version: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => ({
      eventType: r.eventType,
      version: r.version,
      actor: r.actor,
      correlationId: r.correlationId,
      rulesetHash: r.rulesetHash,
      promptHash: r.promptHash,
      payload: (r.payload ?? {}) as Record<string, unknown>,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async replayFold(tenantId: string, serviceOrderId: string) {
    const events = await this.listByOrder(tenantId, serviceOrderId);
    return { events, folded: foldHistoryEvents(events) };
  }
}
