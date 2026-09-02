import { Prisma, PrismaClient } from '@prisma/client';
import { uuidFromSeed } from '../../../common/tenancy/tenant-context';

type Db = PrismaClient | Prisma.TransactionClient;

export type RecordAgentDecisionInput = {
  seed: string;
  tenantId: string;
  caseId?: string | null;
  visitId?: string | null;
  agent: string;
  decision: string;
  explanation: string;
  ruleCited?: string | null;
  readinessScore?: number | null;
  inputsRef?: Record<string, unknown>;
};

export async function upsertAgentDecision(
  db: Db,
  input: RecordAgentDecisionInput,
): Promise<string> {
  const id = uuidFromSeed(input.seed);
  await db.agentDecision.upsert({
    where: { id },
    create: {
      id,
      tenantId: input.tenantId,
      caseId: input.caseId ?? undefined,
      visitId: input.visitId ?? undefined,
      agent: input.agent,
      decision: input.decision,
      explanation: input.explanation,
      ruleCited: input.ruleCited ?? null,
      readinessScore: input.readinessScore ?? null,
      inputsRef: (input.inputsRef ?? {}) as Prisma.InputJsonValue,
    },
    update: {
      decision: input.decision,
      explanation: input.explanation,
      ruleCited: input.ruleCited ?? null,
      readinessScore: input.readinessScore ?? null,
      inputsRef: (input.inputsRef ?? {}) as Prisma.InputJsonValue,
    },
  });
  return id;
}
