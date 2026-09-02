import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';

/**
 * Persist AgentRun plan→act→observe traces (agentic audit spine).
 */
@Injectable()
export class AgentRunService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async start(input: {
    tenantId: string;
    visitId?: string | null;
    caseId?: string | null;
    actor: string;
    mode?: string;
  }) {
    if (!this.prisma?.enabled) return null;
    return this.prisma.db.agentRun.create({
      data: {
        tenantId: input.tenantId,
        visitId: input.visitId ?? null,
        caseId: input.caseId ?? null,
        agent: 'preauth',
        mode: input.mode ?? 'Shadow',
        status: 'Running',
        startedAt: new Date(),
        executionMetadata: { steps: [] },
        createdBy: input.actor,
        updatedBy: input.actor,
      },
    });
  }

  async complete(
    runId: string | null | undefined,
    input: {
      status: 'Succeeded' | 'Failed';
      steps: Array<{ tool: string; ok: boolean; detail?: string }>;
      errorMessage?: string;
      actor: string;
      modelProvider?: string;
    },
  ) {
    if (!this.prisma?.enabled || !runId) return null;
    return this.prisma.db.agentRun.update({
      where: { id: runId },
      data: {
        status: input.status,
        completedAt: new Date(),
        errorMessage: input.errorMessage ?? '',
        executionMetadata: { steps: input.steps },
        modelProvider: input.modelProvider ?? 'bedrock',
        updatedBy: input.actor,
      },
    });
  }
}
