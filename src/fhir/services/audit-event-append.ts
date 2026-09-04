import { createHash } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';

type AuditDb = PrismaClient | Prisma.TransactionClient;

/** Append an AuditEvent with sequence/hash (WP-39) without Nest DI — usable in transactions. */
export async function appendAuditEvent(
  db: AuditDb,
  input: {
    tenantId: string;
    caseId?: string | null;
    action: string;
    actor: string;
    detail?: string;
  },
) {
  const prev = await db.auditEvent.findFirst({
    where: { tenantId: input.tenantId },
    orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }],
  });
  const sequence = (prev?.sequence ?? 0n) + 1n;
  const prevHash = prev?.contentHash ?? null;
  const payload = `${input.tenantId}|${sequence}|${input.action}|${input.actor}|${input.detail ?? ''}|${prevHash ?? ''}`;
  const contentHash = createHash('sha256').update(payload).digest('hex');

  return db.auditEvent.create({
    data: {
      tenantId: input.tenantId,
      caseId: input.caseId ?? null,
      action: input.action,
      actor: input.actor,
      detail: input.detail ?? '',
      sequence,
      contentHash,
      prevHash,
      occurredAt: new Date(),
      hash: Buffer.from(contentHash, 'hex'),
    },
  });
}
