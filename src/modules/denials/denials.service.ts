import { Injectable, NotFoundException } from '@nestjs/common';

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
      status: 'live',
      count: this.denials.size,
    };
  }

  async listDenials(tenantId = 'tenant-default') {
    const list = Array.from(this.denials.values()).filter(
      (d) => !tenantId || tenantId === 'tenant-default' || d.tenantId === tenantId || d.tenantId === 'tenant-default',
    );

    return list.map((d) => ({
      id: d.id,
      denial_number: d.denial_number,
      claim_number: d.claimId,
      claim_id: d.claimId,
      status: d.status,
      fe_case: {
        id: d.id,
        denial_id: d.denial_id,
        denial_number: d.denial_number,
        claimId: d.claimId,
        patientName: d.patientName,
        payer: d.payer,
        amountAed: d.amountAed,
        denialCode: d.denialCode,
        denialReason: d.denialReason,
        status: d.status,
        filedAt: d.filedAt,
      },
    }));
  }

  async getDenialById(id: string, tenantId = 'tenant-default') {
    const denial = Array.from(this.denials.values()).find(
      (d) => d.id === id || d.denial_id === id || d.denial_number === id || d.claimId === id,
    );
    if (!denial) {
      throw new NotFoundException(`Denial ${id} not found.`);
    }
    return {
      id: denial.id,
      denial_number: denial.denial_number,
      claim_number: denial.claimId,
      claim_id: denial.claimId,
      status: denial.status,
      fe_case: {
        id: denial.id,
        denial_id: denial.denial_id,
        denial_number: denial.denial_number,
        claimId: denial.claimId,
        patientName: denial.patientName,
        payer: denial.payer,
        amountAed: denial.amountAed,
        denialCode: denial.denialCode,
        denialReason: denial.denialReason,
        status: denial.status,
        filedAt: denial.filedAt,
      },
    };
  }

  async resolveDenial(id: string, outcome: 'won' | 'lost', tenantId = 'tenant-default') {
    const denial = Array.from(this.denials.values()).find(
      (d) => d.id === id || d.denial_id === id || d.denial_number === id || d.claimId === id,
    );
    if (!denial) {
      throw new NotFoundException(`Denial ${id} not found.`);
    }

    denial.status = outcome === 'won' ? 'Won' : 'Lost';
    denial.updatedAt = new Date();
    this.denials.set(denial.id, denial);

    return {
      denial_id: denial.denial_id,
      denial_status: denial.status,
      appeal_status: denial.status,
      claim_status: outcome === 'won' ? 'Paid' : 'Reconciled',
      remittance_status: outcome === 'won' ? 'Matched' : 'Short-paid',
      fe_case: {
        id: denial.id,
        denial_id: denial.denial_id,
        denial_number: denial.denial_number,
        claimId: denial.claimId,
        patientName: denial.patientName,
        payer: denial.payer,
        amountAed: denial.amountAed,
        denialCode: denial.denialCode,
        denialReason: denial.denialReason,
        status: denial.status,
        filedAt: denial.filedAt,
      },
    };
  }

  async transitionDenial(id: string, newStatus: string, reason?: string, tenantId = 'tenant-default') {
    const denial = Array.from(this.denials.values()).find(
      (d) => d.id === id || d.denial_id === id || d.denial_number === id || d.claimId === id,
    );
    if (!denial) {
      throw new NotFoundException(`Denial ${id} not found.`);
    }

    const mappedStatus =
      newStatus === 'Submitted' || newStatus === 'SUBMITTED'
        ? 'Submitted'
        : newStatus === 'Won' || newStatus === 'WON'
        ? 'Won'
        : newStatus === 'Lost' || newStatus === 'LOST'
        ? 'Lost'
        : 'Pending';

    denial.status = mappedStatus;
    denial.updatedAt = new Date();
    this.denials.set(denial.id, denial);

    return this.getDenialById(denial.id, tenantId);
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

