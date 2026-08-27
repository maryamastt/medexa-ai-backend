import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { encryptPhi } from '../../infrastructure/database/phi-crypto';
import type { FieldError } from '../validators/errors';

export type QuarantineContext = {
  tenantId: string;
  source: string;
  actor?: string;
  correlationId?: string;
  resourceType: string;
  payload: unknown;
};

/** Persists invalid inbound resources without logging or storing plaintext PHI. */
@Injectable()
export class QuarantineService {
  constructor(private readonly prisma: PrismaService) {}

  async record(context: QuarantineContext, issues: FieldError[]) {
    const serialized = JSON.stringify(context.payload ?? null);
    const encrypted = encryptPhi(serialized);
    const payload = {
      encrypted: encrypted?.toString('base64') ?? '',
      algorithm: 'AES-256-GCM',
      encoding: 'base64',
      sha256: createHash('sha256').update(serialized).digest('hex'),
      byteLength: Buffer.byteLength(serialized),
      source: context.source,
      correlationId: context.correlationId ?? null,
    } satisfies Prisma.InputJsonObject;

    return this.prisma.quarantinedResource.create({
      data: {
        tenantId: context.tenantId,
        resourceType: context.resourceType,
        issues: issues as unknown as Prisma.InputJsonValue,
        payload,
        profileVersion: 'FHIR-R4-MEDEXA-1.0.0',
        createdBy: context.actor ?? 'system',
        updatedBy: context.actor ?? 'system',
      },
    });
  }
}
