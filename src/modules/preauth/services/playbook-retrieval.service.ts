import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';

export interface RetrievalChunk {
  source: 'PriorAuthPolicy' | 'PayerPlaybook' | 'PayerInsight';
  ref: string;
  text: string;
}

/**
 * Minimal retrieval for MN narrative (RAG without full vector index yet).
 * Pulls policyRef + playbook insights for the payer — grounds Claude, reduces hallucination.
 */
@Injectable()
export class PlaybookRetrievalService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async retrieve(input: {
    tenantId: string;
    payerName?: string | null;
    payerCode?: string | null;
    serviceCode: string;
    policyRef?: string | null;
  }): Promise<RetrievalChunk[]> {
    const chunks: RetrievalChunk[] = [];
    if (input.policyRef) {
      chunks.push({
        source: 'PriorAuthPolicy',
        ref: input.policyRef,
        text: `Policy reference for ${input.serviceCode}: ${input.policyRef}`,
      });
    }

    if (!this.prisma?.enabled) return chunks;

    const policy = await this.prisma.raw.priorAuthPolicy.findFirst({
      where: {
        deletedAt: null,
        serviceCode: input.serviceCode,
        OR: [
          { payer: input.payerName ?? '' },
          { payer: input.payerCode ?? '' },
          { payer: '' },
        ],
      },
    });
    if (policy) {
      chunks.push({
        source: 'PriorAuthPolicy',
        ref: policy.policyRef,
        text: `${policy.serviceLabel}: requirement=${policy.requirement}; condition=${policy.condition ?? 'none'}; docs=${JSON.stringify(policy.requiredDocs)}`,
      });
    }

    const payer = await this.prisma.raw.payer.findFirst({
      where: {
        deletedAt: null,
        OR: [
          ...(input.payerCode ? [{ payerCode: input.payerCode }] : []),
          ...(input.payerName ? [{ name: input.payerName }] : []),
        ],
      },
    });
    if (!payer) return chunks;

    const playbook = await this.prisma.db.payerPlaybook.findFirst({
      where: { tenantId: input.tenantId, payerId: payer.id, deletedAt: null },
      include: {
        insights: {
          where: { deletedAt: null },
          take: 5,
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (playbook?.summary) {
      chunks.push({
        source: 'PayerPlaybook',
        ref: playbook.id,
        text: playbook.summary,
      });
    }
    for (const insight of playbook?.insights ?? []) {
      chunks.push({
        source: 'PayerInsight',
        ref: insight.id,
        text: `[${insight.kind}] ${insight.text}`,
      });
    }
    return chunks;
  }
}
