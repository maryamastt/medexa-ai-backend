import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { requireCurrentTenantId, getCurrentTenantId } from '../../common/tenancy/tenant-context';
import { auditEventToFhir } from '../mappers/audit-event.mapper';

/**
 * Append-only AuditEvent writer (WP-39).
 * Computes hash chain; DB triggers refuse UPDATE/DELETE.
 */
@Injectable()
export class AuditEventWriter {
  constructor(private readonly prisma: PrismaService) {}

  async append(input: {
    tenantId?: string;
    caseId?: string | null;
    action: string;
    actor: string;
    detail?: string;
  }) {
    const tenantId = input.tenantId ?? getCurrentTenantId() ?? requireCurrentTenantId();
    const prev = await this.prisma.auditEvent.findFirst({
      where: { tenantId },
      orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }],
    });
    const sequence = (prev?.sequence ?? 0n) + 1n;
    const prevHash = prev?.contentHash ?? null;
    const payload = `${tenantId}|${sequence}|${input.action}|${input.actor}|${input.detail ?? ''}|${prevHash ?? ''}`;
    const contentHash = createHash('sha256').update(payload).digest('hex');

    const row = await this.prisma.auditEvent.create({
      data: {
        tenantId,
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
      include: { case: { select: { caseRef: true } } },
    });
    return { row, fhir: auditEventToFhir(row) };
  }
}
