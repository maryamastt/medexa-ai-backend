import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import {
  RcmPipelineHandoffStatus,
  WP31_AUDIT_ACTION,
  WP31_DOMAIN_EVENT,
  wp31IdempotencyKey,
} from './rcm-pipeline.constants';

export type PendingHandoffRow = {
  id: string;
  tenantId: string;
  caseId: string;
  consultationNoteId: string;
  idempotencyKey: string;
  status: string;
  eventId: string;
  created: boolean;
};

export async function syncCaseEligibilityReferenceInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    caseId: string;
    visitId: string;
    actorId: string;
  },
): Promise<void> {
  const visit = await tx.visit.findFirst({
    where: { id: input.visitId, tenantId: input.tenantId, deletedAt: null },
  });
  const caseRow = await tx.case.findFirst({
    where: { id: input.caseId, tenantId: input.tenantId, deletedAt: null },
  });
  if (!visit || !caseRow) return;

  const visitRef = visit.eligibilityReference?.trim() ?? '';
  const caseRef = caseRow.eligibilityReference?.trim() ?? '';
  if (!visitRef || caseRef === visitRef) return;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(visitRef)) {
    return;
  }

  await tx.case.update({
    where: { id: input.caseId },
    data: { eligibilityReference: visitRef, updatedBy: input.actorId },
  });
}

export async function appendWp31AuditEvent(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    caseId: string;
    actor: string;
    action: string;
    detail: Record<string, unknown>;
  },
): Promise<void> {
  const prev = await tx.auditEvent.findFirst({
    where: { tenantId: input.tenantId },
    orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }],
  });
  const sequence = (prev?.sequence ?? 0) + 1;
  const prevHash = prev?.contentHash ?? null;
  const detail = JSON.stringify(input.detail);
  const payload = `${input.tenantId}|${sequence}|${input.action}|${input.actor}|${detail}|${prevHash ?? ''}`;
  const contentHash = createHash('sha256').update(payload).digest('hex');

  await tx.auditEvent.create({
    data: {
      tenantId: input.tenantId,
      caseId: input.caseId,
      action: input.action,
      actor: input.actor,
      detail,
      sequence,
      contentHash,
      prevHash,
    },
  });
}

export async function ensurePendingHandoffInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    caseId: string;
    consultationNoteId: string;
    actorId: string;
  },
): Promise<PendingHandoffRow> {
  const idempotencyKey = wp31IdempotencyKey(input.tenantId, input.caseId);
  const existing = await tx.rcmPipelineHandoff.findFirst({
    where: { idempotencyKey },
  });
  if (existing) {
    return {
      id: existing.id,
      tenantId: existing.tenantId,
      caseId: existing.caseId,
      consultationNoteId: existing.consultationNoteId,
      idempotencyKey: existing.idempotencyKey,
      status: existing.status,
      eventId: existing.eventId,
      created: false,
    };
  }

  const eventId = randomUUID();
  const created = await tx.rcmPipelineHandoff.create({
    data: {
      tenantId: input.tenantId,
      caseId: input.caseId,
      consultationNoteId: input.consultationNoteId,
      idempotencyKey,
      status: RcmPipelineHandoffStatus.PENDING,
      eventId,
    },
  });

  await appendWp31AuditEvent(tx, {
    tenantId: input.tenantId,
    caseId: input.caseId,
    actor: input.actorId,
    action: WP31_AUDIT_ACTION.HANDOFF_CREATED,
    detail: {
      consultationNoteId: input.consultationNoteId,
      idempotencyKey,
      eventId,
      domainEvent: WP31_DOMAIN_EVENT,
    },
  });

  return {
    id: created.id,
    tenantId: created.tenantId,
    caseId: created.caseId,
    consultationNoteId: created.consultationNoteId,
    idempotencyKey: created.idempotencyKey,
    status: created.status,
    eventId: created.eventId,
    created: true,
  };
}

export async function findHandoffForCaseInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  caseId: string,
): Promise<PendingHandoffRow | null> {
  const row = await tx.rcmPipelineHandoff.findFirst({
    where: { tenantId, caseId },
  });
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenantId,
    caseId: row.caseId,
    consultationNoteId: row.consultationNoteId,
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    eventId: row.eventId,
    created: false,
  };
}
