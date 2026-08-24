import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { isUuid, uuidFromSeed } from '../../common/tenancy/tenant-context';

export interface DenialUpsertInput {
  id: string;
  denial_id: string;
  denial_number: string;
  claimId: string;
  patientName: string;
  payer: string;
  amountAed: number;
  denialCode: string;
  denialReason: string;
  status: string;
  tenantId: string;
  payerId?: string;
  caseId?: string;
}

export interface DenialRecord {
  id: string;
  denial_id: string;
  denial_number: string;
  claimId: string;
  patientName: string;
  payer: string;
  amountAed: number;
  denialCode: string;
  denialReason: string;
  status: string;
  filedAt: string;
}

@Injectable()
export class DenialsService {
  private readonly denials = new Map<string, DenialRecord>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  status() {
    return {
      module: 'denials',
      status: this.prisma?.enabled ? 'ready' : 'memory',
      count: this.denials.size,
    };
  }

  async upsertDenial(input: DenialUpsertInput): Promise<DenialRecord> {
    const existing = this.denials.get(input.denial_number) ?? this.denials.get(input.id);
    const record: DenialRecord = {
      id: existing?.id ?? (isUuid(input.id) ? input.id : randomUUID()),
      denial_id: input.denial_id,
      denial_number: input.denial_number,
      claimId: input.claimId,
      patientName: input.patientName,
      payer: input.payer,
      amountAed: input.amountAed,
      denialCode: input.denialCode,
      denialReason: input.denialReason,
      status: input.status,
      filedAt: existing?.filedAt ?? new Date().toISOString(),
    };
    this.denials.set(record.denial_number, record);
    this.denials.set(record.id, record);

    if (this.prisma?.canPersist(input.tenantId) && isUuid(input.tenantId)) {
      const db = this.prisma;
      await db.runWithTenant({ tenantId: input.tenantId }, async () => {
        const tx = db.db;
        const payerCode = input.payer || 'UNKNOWN';
        const payer = await tx.payer.upsert({
          where: { payerCode },
          create: {
            id: input.payerId && isUuid(input.payerId)
              ? input.payerId
              : uuidFromSeed(`payer:${payerCode}`),
            payerCode,
            name: payerCode,
          },
          update: {},
        });
        const spine = tx as typeof tx & {
          denialCode: { upsert: (args: unknown) => Promise<unknown> };
          denialCase: { upsert: (args: unknown) => Promise<unknown> };
        };
        await spine.denialCode.upsert({
          where: { code: input.denialCode },
          create: {
            code: input.denialCode,
            description: input.denialReason || input.denialCode,
            family: 'CODE',
          },
          update: {},
        });
        await spine.denialCase.upsert({
          where: { id: record.id },
          create: {
            id: record.id,
            tenantId: input.tenantId,
            caseId: input.caseId && isUuid(input.caseId) ? input.caseId : null,
            claimId: input.claimId,
            payerId: payer.id,
            denialCodeId: input.denialCode,
            amountAed: input.amountAed,
            status: input.status === 'Pending' ? 'DRAFT' : input.status,
            rootCause: input.denialReason || 'CODE',
          },
          update: {
            amountAed: input.amountAed,
            status: input.status === 'Pending' ? 'DRAFT' : input.status,
            denialCodeId: input.denialCode,
          },
        });
      });
    }

    return record;
  }
}
