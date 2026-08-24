import { Injectable } from '@nestjs/common';

export interface DenialCaseEntity {
  id: string;
  denial_id: string;
  denial_number: string;
  appeal_id?: string;
  claimId: string;
  patientName: string;
  payer: string;
  amountAed: number;
  denialCode: string;
  denialReason: string;
  status: 'Draft' | 'Submitted' | 'Pending' | 'Won' | 'Lost';
  filedAt: string;
  tenantId: string;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class DenialsService {
  private denials = new Map<string, DenialCaseEntity>();

  status() {
    return {
      module: 'denials',
      status: 'skeleton',
      message: 'Module scaffolded — business logic not implemented yet.',
    };
  }

  public upsertDenial(denial: Partial<DenialCaseEntity> & { claimId: string; tenantId?: string }) {
    const id =
      denial.id ??
      (denial.claimId.startsWith('APL-')
        ? denial.claimId
        : `APL-${denial.claimId.replace(/^(CLM|clm)[-_]?/, '') || '1002'}`);
    const entity: DenialCaseEntity = {
      id,
      denial_id: denial.denial_id ?? id,
      denial_number: denial.denial_number ?? id,
      claimId: denial.claimId,
      patientName: denial.patientName ?? '—',
      payer: denial.payer ?? '—',
      amountAed: denial.amountAed ?? 0,
      denialCode: denial.denialCode ?? 'PRCE-002',
      denialReason: denial.denialReason ?? 'Disputed shortfall',
      status: denial.status ?? 'Pending',
      filedAt: denial.filedAt ?? new Date().toISOString(),
      tenantId: denial.tenantId ?? 'tenant-default',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.denials.set(entity.id, entity);
    return entity;
  }
}
