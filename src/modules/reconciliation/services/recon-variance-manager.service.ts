import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { FlagVarianceDto } from '../dto/flag-variance.dto';
import {
  ResolveVarianceDto,
  ResolveVarianceResponseDto,
} from '../dto/resolve-variance.dto';
import { ResolveExceptionResponseDto } from '../dto/resolve-exception.dto';
import {
  CaseReference,
  ReconciliationEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  PaymentStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';
import {
  ReconInvalidStateTransitionError,
  ReconValidationFailedError,
} from '../errors/recon.errors';
import { coerceVarianceReasonCode } from '../compat';
import { DenialsService } from '../../denials/denials.service';
import { VarianceService, FlagVarianceResult } from './variance.service';
import { ReconciliationRepository } from '../reconciliation.repository';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { ReconStateService } from './recon-state.service';
import { isUuid } from '../../../common/tenancy/tenant-context';
import { mapAppealStatusToWorklist } from './derive-recon-next-action';

@Injectable()
export class ReconVarianceManagerService {
  private readonly logger = new Logger(ReconVarianceManagerService.name);

  constructor(
    private readonly state: ReconStateService,
    private readonly varianceService: VarianceService,
    private readonly denialsService: DenialsService,
    private readonly repo: ReconciliationRepository,
    private readonly adjustmentLedger: RemittanceAdjustmentLedgerService,
  ) {}

  findVarianceForClaim(recon: ReconciliationEntity): VarianceEntity | undefined {
    const direct = Array.from(this.state.variances.values()).find(
      (v) => v.reconciliationId === recon.id,
    );
    if (direct) return direct;
    return Array.from(this.state.variances.values()).find((v) => {
      const linked = this.state.reconciliations.get(v.reconciliationId);
      return linked?.claimId === recon.claimId && linked?.tenantId === recon.tenantId;
    });
  }

  findOpenVarianceForClaim(claimId: string): VarianceEntity | null {
    return (
      Array.from(this.state.variances.values()).find((v) => {
        const recon = this.state.reconciliations.get(v.reconciliationId);
        return (
          recon?.claimId === claimId &&
          v.status === VarianceStatus.INVESTIGATING
        );
      }) ?? null
    );
  }

  findOpenVarianceForRecon(reconciliationId: string): VarianceEntity | null {
    return (
      Array.from(this.state.variances.values()).find(
        (v) =>
          v.reconciliationId === reconciliationId &&
          v.status === VarianceStatus.INVESTIGATING,
      ) ?? null
    );
  }

  async listVariances(tenantId: string) {
    if (this.repo.canPersist(tenantId)) {
      const ctx = await this.repo.loadWorklistContext(tenantId);
      for (const v of ctx.variances) this.state.variances.set(v.id, v);
      for (const r of ctx.reconciliations) this.state.reconciliations.set(r.id, r);
    }
    return Array.from(this.state.variances.values())
      .filter(
        (v) =>
          !tenantId ||
          tenantId === 'tenant-default' ||
          v.tenantId === tenantId ||
          v.tenantId === 'tenant-default',
      )
      .map((v) => {
        const recon = this.state.reconciliations.get(v.reconciliationId);
        return {
          id: v.id,
          reconciliation: v.reconciliationId,
          remit_line: v.remitLineId,
          amount_aed: v.amountAed,
          denial_code: v.denialCodeId,
          reason: v.reason,
          reason_code: v.reasonCode,
          status: v.status,
          owner: v.ownerDisplayName ?? v.ownerId,
          due_at: v.dueAt?.toISOString() ?? null,
          resolved_aed: v.resolvedAed,
          routed_to_appeal: v.routedToAppeal,
          appeal_id: v.appealId,
          claim_number: recon?.claimId ?? null,
          created_at: v.createdAt.toISOString(),
        };
      });
  }

  async flagVariance(
    caseId: string,
    dto: FlagVarianceDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
    loadReconFn?: (id: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ): Promise<any> {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.state.loadRecon(caseId, tenantId);

    const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
    const remitLines = remittance?.lines ?? [];

    const caseRef = this.state.cases.get(recon.caseId) ?? {
      id: recon.caseId,
      caseRef: recon.claimId,
      tenantId,
      payerId: recon.payerId,
      paymentStatus: PaymentStatus.NOT_DUE,
      status: 'PENDING',
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const existingOpenVariance = Array.from(this.state.variances.values()).find(
      (v) => v.reconciliationId === recon.id && v.status === VarianceStatus.INVESTIGATING,
    );

    const reasonCode =
      dto.reasonCode ??
      coerceVarianceReasonCode(
        dto.reason_code ?? dto.variance_reason ?? dto.varianceReason,
      ) ??
      VarianceReasonCode.GENUINE_UNDERPAYMENT;

    const reasoning = dto.reasoning ?? '';
    const dueDate = dto.dueDate ?? dto.due_date;

    const result = this.varianceService.flagVariance({
      reconciliation: recon,
      remitLines,
      caseRef,
      reviewerId,
      reasonCode,
      reasoning,
      ownerId: dto.ownerId,
      ownerDisplayName: dto.ownerName ?? dto.owner_name,
      dueDate,
      existingOpenVariance,
      openExceptionCount: this.state.countOpenExceptions(recon.id),
    });

    this.state.variances.set(result.variance.id, result.variance);
    this.state.cases.set(caseRef.id, result.updatedCase);
    this.state.audits.push(result.auditPayload);

    this.state.emitReconEvent('reconciliation.variance.flagged', tenantId, {
      varianceId: result.variance.id,
      reconciliationId: recon.id,
      claimId: recon.claimId,
      amountAed: result.variance.amountAed,
      routedToAppeal: result.variance.routedToAppeal,
    });
    if (result.variance.routedToAppeal) {
      this.state.emitReconEvent('variance.routed_to_appeal', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    } else {
      this.state.emitReconEvent('variance.investigation_opened', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertVariance(tenantId, result.variance);
      if (isUuid(caseRef.id)) {
        await this.repo.updateCasePayment(
          tenantId,
          caseRef.id,
          result.updatedCase.paymentStatus,
          result.updatedCase.status,
        );
      }
    }

    const denialDisplayId = recon.claimId.startsWith('APL-')
      ? recon.claimId
      : `APL-${recon.claimId.replace(/^(CLM|clm)[-_]?/, '')}`;

    const payload = {
      claim_status: result.updatedCase.status || 'Pending',
      payment_status:
        result.updatedCase.paymentStatus === PaymentStatus.PAID
          ? 'Paid'
          : result.updatedCase.paymentStatus === PaymentStatus.RECONCILED
          ? 'Reconciled'
          : 'PartiallyPaid',
      variance: {
        id: result.variance.id,
        reconciliation: result.variance.reconciliationId,
        remit_line: result.variance.remitLineId,
        amount_aed: result.variance.amountAed,
        denial_code: result.variance.denialCodeId,
        reason: result.variance.reason,
        reason_code: result.variance.reasonCode,
        status: result.variance.status,
        owner: result.variance.ownerDisplayName ?? result.variance.ownerId,
        due_at: result.variance.dueAt?.toISOString() ?? null,
        resolved_aed: result.variance.resolvedAed,
        routed_to_appeal: result.variance.routedToAppeal,
        appeal_id: result.variance.appealId,
        created_at: result.variance.createdAt.toISOString(),
      },
      denial_routed: result.variance.routedToAppeal,
      appeal_id: denialDisplayId,
      denial: null as Record<string, unknown> | null,
      paymentStatus: result.updatedCase.paymentStatus,
      varianceId: result.variance.id,
      amountAed: result.variance.amountAed,
      denialRouted: result.variance.routedToAppeal,
      appealId: result.variance.appealId,
    };

    if (result.variance.routedToAppeal) {
      const denialCaseId = await this.ensureDenialForVariance(tenantId, result.variance);
      if (denialCaseId) {
        const serialized = this.denialsService.serializeDenial(
          await this.denialsService.getById(denialCaseId),
        );
        payload.denial = serialized.fe_case;
        payload.appeal_id = serialized.fe_case.appeal_id;
        payload.appealId = serialized.fe_case.appeal_id;
        payload.denial_routed = true;
      } else if (!this.repo.canPersist(tenantId)) {
        const handoffDenial = (await this.denialsService.ingestReconHandoff({
          claimId: recon.claimId,
          caseId: recon.caseId,
          payerId: recon.payerId,
          amountAed: result.variance.amountAed,
          denialCode: result.variance.denialCodeId ?? 'PRCE-002',
          denialReason: result.variance.reason ?? 'Disputed shortfall',
          reasonCode: String(result.variance.reasonCode),
          remittanceId: remittance?.id ?? '',
          tenantId,
          varianceId: result.variance.id,
          patientName: caseRef.patientName ?? '—',
          payerName: caseRef.payerName ?? recon.payerId,
        })) as unknown as Record<string, unknown>;
        payload.denial = {
          id: handoffDenial.denial_number ?? handoffDenial.id,
          denial_id: handoffDenial.denial_id ?? handoffDenial.id,
          denial_number: handoffDenial.denial_number,
          claimId: handoffDenial.claimId,
          patientName: handoffDenial.patientName,
          payer: handoffDenial.payer,
          amountAed: handoffDenial.amountAed,
          denialCode: handoffDenial.denialCode,
          denialReason: handoffDenial.denialReason,
          status: handoffDenial.status,
          filedAt: handoffDenial.filedAt,
        };
        payload.appeal_id = String(handoffDenial.id ?? '');
        payload.appealId = String(handoffDenial.id ?? '');
      }
    }

    return payload;
  }

  async resolveVarianceForCase(
    caseId: string,
    body: any,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
    loadReconFn?: (id: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ) {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : this.state.reconciliations.get(caseId);
    if (!recon) {
      throw new NotFoundException(`No reconciliation found for case ${caseId}.`);
    }

    const variance = Array.from(this.state.variances.values()).find(
      (v) => v.reconciliationId === recon.id && v.status === VarianceStatus.INVESTIGATING,
    );
    if (!variance) {
      throw new NotFoundException(`No open investigating variance found for case ${caseId}.`);
    }

    const outcome = body.outcome ?? body.resolution ?? 'recovered';
    const resolution =
      String(outcome).toLowerCase() === 'written_off' || String(outcome).toLowerCase() === 'writtenoff'
        ? VarianceStatus.WRITTEN_OFF
        : VarianceStatus.RECOVERED;

    const resolvedAed = body.resolved_amount ?? body.resolvedAed ?? (resolution === VarianceStatus.RECOVERED ? variance.amountAed : 0);

    const resolveRes = await this.resolveVariance(
      variance.id,
      {
        resolution,
        resolvedAed,
        notes: body.notes ?? body.reasoning ?? 'Resolved via dashboard',
      },
      tenantId,
      actorId,
    );

    return {
      claim_status: resolution === VarianceStatus.RECOVERED ? 'Paid' : 'Reconciled',
      payment_status: resolution === VarianceStatus.RECOVERED ? 'Paid' : 'Reconciled',
      variance: {
        id: variance.id,
        status: resolveRes.status,
        resolved_aed: resolveRes.resolvedAed,
      },
      outcome,
    };
  }

  async resolveVariance(
    varianceId: string,
    dto: ResolveVarianceDto,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
  ): Promise<ResolveVarianceResponseDto> {
    const variance = this.state.variances.get(varianceId);
    if (!variance || variance.tenantId !== tenantId) {
      throw new NotFoundException(`Variance ${varianceId} not found.`);
    }

    if (
      variance.routedToAppeal &&
      variance.status === VarianceStatus.INVESTIGATING
    ) {
      throw new ReconInvalidStateTransitionError(
        'Variance is in the denials appeal workflow. Record Won/Lost on the Denials worklist (WP-93).',
      );
    }

    if (variance.status !== VarianceStatus.INVESTIGATING) {
      throw new ReconInvalidStateTransitionError(
        `Variance ${varianceId} is already resolved (${variance.status}).`,
      );
    }

    const action = String(dto.action ?? '').toUpperCase();
    let resolution = dto.resolution;
    if (!resolution && action === 'WRITE_OFF') {
      resolution = VarianceStatus.WRITTEN_OFF;
    } else if (!resolution && action === 'RECOVERED') {
      resolution = VarianceStatus.RECOVERED;
    }

    if (resolution === VarianceStatus.WRITTEN_OFF || action === 'WRITE_OFF') {
      const reason = dto.reason ?? dto.notes;
      if (!reason || !reason.trim()) {
        throw new ReconValidationFailedError('reason absent on a write-off');
      }
    }

    if (!resolution) {
      resolution = VarianceStatus.RECOVERED;
    }

    const result = this.varianceService.resolveVariance({
      variance,
      resolution,
      resolvedAed: dto.resolvedAed,
      notes: dto.notes ?? dto.reason,
      actorId,
    });

    this.state.variances.set(varianceId, result.resolvedVariance);

    const recon = this.state.reconciliations.get(variance.reconciliationId);
    if (recon) {
      if (!recon.postedAt) {
        recon.postedAt = result.resolvedVariance.resolvedAt ?? new Date();
        recon.updatedAt = new Date();
        this.state.reconciliations.set(recon.id, recon);
      }
      const caseRef = this.state.cases.get(recon.caseId);
      if (caseRef) {
        caseRef.paymentStatus =
          result.resolvedVariance.status === VarianceStatus.RECOVERED
            ? PaymentStatus.PAID
            : PaymentStatus.RECONCILED;
        this.state.cases.set(caseRef.id, caseRef);
        if (this.repo.canPersist(tenantId) && isUuid(caseRef.id)) {
          await this.repo.updateCasePayment(
            tenantId,
            caseRef.id,
            caseRef.paymentStatus,
            caseRef.status,
          );
        }
      }
      if (this.repo.canPersist(tenantId)) {
        await this.repo.updateReconciliation(tenantId, recon);
      }
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertVariance(tenantId, result.resolvedVariance);
    }

    const eventName =
      result.resolvedVariance.status === VarianceStatus.WRITTEN_OFF
        ? 'variance.written_off'
        : 'reconciliation.variance.resolved';
    this.state.emitReconEvent(eventName, tenantId, {
      varianceId,
      reconciliationId: variance.reconciliationId,
      status: result.resolvedVariance.status,
      resolvedAed: result.resolvedVariance.resolvedAed,
    });

    return {
      varianceId,
      status: result.resolvedVariance.status,
      resolvedAed: result.resolvedVariance.resolvedAed,
      resolvedAt: result.resolvedVariance.resolvedAt?.toISOString() ?? new Date().toISOString(),
    };
  }

  async commitFlagVarianceResult(
    tenantId: string,
    recon: ReconciliationEntity,
    caseRef: CaseReference,
    remittance: RemittanceEntity | null,
    result: FlagVarianceResult,
    unpaidMissingLines: Array<{ serviceLineId: string; activityId: string; netAed: number }> = [],
  ): Promise<Partial<ResolveExceptionResponseDto>> {
    this.state.variances.set(result.variance.id, result.variance);
    this.state.cases.set(caseRef.id, result.updatedCase);
    this.state.audits.push(result.auditPayload);

    this.state.emitReconEvent('reconciliation.variance.flagged', tenantId, {
      varianceId: result.variance.id,
      reconciliationId: recon.id,
      claimId: recon.claimId,
      amountAed: result.variance.amountAed,
      routedToAppeal: result.variance.routedToAppeal,
    });
    if (result.variance.routedToAppeal) {
      this.state.emitReconEvent('variance.routed_to_appeal', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertVariance(tenantId, result.variance);
      if (isUuid(caseRef.id)) {
        await this.repo.updateCasePayment(
          tenantId,
          caseRef.id,
          result.updatedCase.paymentStatus,
          result.updatedCase.status,
        );
      }
    }

    const variancePayload = {
      id: result.variance.id,
      reconciliation: result.variance.reconciliationId,
      remit_line: result.variance.remitLineId,
      amount_aed: result.variance.amountAed,
      denial_code: result.variance.denialCodeId,
      reason: result.variance.reason,
      reason_code: result.variance.reasonCode,
      status: result.variance.status,
      routed_to_appeal: result.variance.routedToAppeal,
      appeal_id: result.variance.appealId,
      created_at: result.variance.createdAt.toISOString(),
    };

    const response: Partial<ResolveExceptionResponseDto> = {
      denial_routed: result.variance.routedToAppeal,
      variance: variancePayload,
      denial: null,
    };

    if (result.variance.routedToAppeal) {
      const denialCaseId = await this.ensureDenialForVariance(tenantId, result.variance);
      if (denialCaseId) {
        const serialized = this.denialsService.serializeDenial(
          await this.denialsService.getById(denialCaseId),
        );
        response.denial = serialized.fe_case;
        response.denial_routed = true;
      } else {
        const handoffDenial = (await this.denialsService.ingestReconHandoff({
          claimId: recon.claimId,
          caseId: recon.caseId,
          payerId: recon.payerId,
          amountAed: result.variance.amountAed,
          denialCode: result.variance.denialCodeId ?? 'PRCE-002',
          denialReason: result.variance.reason ?? 'Disputed shortfall',
          reasonCode: String(result.variance.reasonCode),
          remittanceId: remittance?.id ?? '',
          tenantId,
          varianceId: result.variance.id,
          patientName: caseRef.patientName ?? '—',
          payerName: caseRef.payerName ?? recon.payerId,
        })) as unknown as Record<string, unknown>;
        response.denial = {
          id: handoffDenial.denial_number ?? handoffDenial.id,
          denial_id: handoffDenial.denial_id ?? handoffDenial.id,
          denial_number: handoffDenial.denial_number,
          claimId: handoffDenial.claimId,
          patientName: handoffDenial.patientName,
          payer: handoffDenial.payer,
          amountAed: handoffDenial.amountAed,
          denialCode: handoffDenial.denialCode,
          denialReason: handoffDenial.denialReason,
          status: handoffDenial.status,
          filedAt: handoffDenial.filedAt,
        };
        response.denial_routed = true;
      }
    }

    if (unpaidMissingLines.length > 0) {
      for (const line of unpaidMissingLines) {
        this.adjustmentLedger.createExpectation({
          tenantId,
          claimId: recon.claimId,
          activityId: line.activityId,
          serviceLineId: line.serviceLineId,
          expectedAed: line.netAed,
          originRemittanceId: remittance?.id ?? recon.remittanceId ?? '',
          reconciliationId: recon.id,
          varianceId: result.variance.id,
        });
      }
    }

    return response;
  }

  async materializeRoutedDenials(
    tenantId: string,
    variances: VarianceEntity[],
  ): Promise<void> {
    this.state.denialCaseByVarianceId.clear();
    this.state.denialMetaByVarianceId.clear();
    this.state.denialMaterializationFailed.clear();
    for (const v of variances) {
      if (!v.routedToAppeal) continue;
      const denialCaseId = await this.ensureDenialForVariance(tenantId, v);
      if (!denialCaseId) {
        if (this.repo.canPersist(tenantId)) {
          this.state.denialMaterializationFailed.set(
            v.id,
            'Denial case could not be created — retry from Denials or contact support',
          );
        }
        continue;
      }
      this.state.denialCaseByVarianceId.set(v.id, denialCaseId);
      try {
        const denial = await this.denialsService.getById(denialCaseId);
        const appealStatus = denial.appeals?.[0]?.status ?? null;
        const denialStatus = mapAppealStatusToWorklist(denial.status, appealStatus);
        this.state.denialMetaByVarianceId.set(v.id, {
          denialStatus,
          appealStatus: appealStatus ? String(appealStatus) : null,
        });
      } catch (err) {
        this.logger.warn(
          `denialMeta ${denialCaseId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  async ensureDenialForVariance(
    tenantId: string,
    variance: VarianceEntity,
  ): Promise<string | null> {
    if (!variance.routedToAppeal || !this.repo.canPersist(tenantId) || !isUuid(variance.id)) {
      return null;
    }
    try {
      const denial = await this.repo.withTenantDb(tenantId, async (db) => {
        await this.repo.upsertVarianceOnDb(db, tenantId, variance);
        return this.denialsService.createDenialFromVariance(variance.id, tenantId, db);
      });
      const appealId = (denial as { appeals?: { id: string }[] }).appeals?.[0]?.id;
      if (appealId) {
        variance.appealId = appealId;
        variance.routedToAppeal = true;
        this.state.variances.set(variance.id, variance);
        await this.repo.upsertVariance(tenantId, variance);
      }
      return String((denial as { id: string }).id);
    } catch (err) {
      this.logger.warn(
        `ensureDenialForVariance ${variance.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }
}
