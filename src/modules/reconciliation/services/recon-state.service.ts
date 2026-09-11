import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import { ReconExceptionStatus } from '../enums';
import {
  DomainEventEnvelope,
  DomainEventName,
  makeDomainEvent,
} from '../../../common/contracts/domain-events';
import { ReconciliationRepository } from '../reconciliation.repository';

/**
 * Shared state store and persistence gate for the reconciliation domain.
 * ponytail: process-local Maps — single-instance skeleton; upgrade -> Prisma-only when canPersist.
 */
@Injectable()
export class ReconStateService {
  private readonly logger = new Logger(ReconStateService.name);

  readonly remittances = new Map<string, RemittanceEntity>();
  readonly reconciliations = new Map<string, ReconciliationEntity>();
  readonly variances = new Map<string, VarianceEntity>();
  readonly exceptions = new Map<string, ReconExceptionEntity>();
  readonly cases = new Map<string, CaseReference>();
  readonly submissions = new Map<string, ClaimSubmissionReference>();
  readonly txRefs = new Set<string>();
  readonly audits: Record<string, unknown>[] = [];
  readonly reconEvents: DomainEventEnvelope[] = [];
  /** Populated during worklist load — variance id -> persisted DenialCase id. */
  readonly denialCaseByVarianceId = new Map<string, string>();
  /** Populated during worklist load — variance id -> denial/appeal status for worklist. */
  readonly denialMetaByVarianceId = new Map<
    string,
    { denialStatus: string | null; appealStatus: string | null }
  >();
  /** WP-85 — routed variance where ensureDenialForVariance failed (surfaced on worklist). */
  readonly denialMaterializationFailed = new Map<string, string>();

  constructor(private readonly repo: ReconciliationRepository) {}

  /**
   * Prisma-only fail-closed in production (or RECON_REQUIRE_PRISMA=true).
   * Jest/test keeps Map-only writes when !canPersist.
   */
  assertPersistAllowed(tenantId: string): boolean {
    const ok = this.repo.canPersist(tenantId);
    if (
      !ok &&
      (process.env.NODE_ENV === 'production' ||
        process.env.RECON_REQUIRE_PRISMA === 'true')
    ) {
      throw new ServiceUnavailableException(
        'Reconciliation persistence unavailable (Prisma required).',
      );
    }
    return ok;
  }

  countOpenExceptions(reconciliationId: string): number {
    return this.exceptionsForRecon(reconciliationId).filter(
      (e) => e.status === ReconExceptionStatus.OPEN,
    ).length;
  }

  exceptionsForRecon(reconciliationId: string): ReconExceptionEntity[] {
    return Array.from(this.exceptions.values()).filter(
      (e) => e.reconciliationId === reconciliationId,
    );
  }

  /** Exposed for contract tests. */
  getEmittedReconEvents(): DomainEventEnvelope[] {
    return [...this.reconEvents];
  }

  emitReconEvent(
    name: DomainEventName,
    tenantId: string,
    payload: Record<string, unknown>,
    meta?: { correlationId?: string },
  ): void {
    const event = makeDomainEvent(name, tenantId, payload, meta);
    this.reconEvents.push(event);
    this.logger.debug(`recon domain event ${name} tenant=${tenantId}`);
  }

  /** ponytail: materiality tolerance removed — only variance === 0 is MATCHED (WP-81). */
  async resolveMaterialityTolerance(_tenantId: string): Promise<number> {
    return 0;
  }

  async loadRecon(caseId: string, tenantId?: string): Promise<ReconciliationEntity> {
    if (tenantId && this.repo.canPersist(tenantId)) {
      const found = await this.repo.findReconciliation(tenantId, caseId);
      if (found) {
        this.reconciliations.set(found.recon.id, found.recon);
        if (found.remittance) this.remittances.set(found.remittance.id, found.remittance);
        if (found.caseRef) this.cases.set(found.caseRef.id, found.caseRef);
        if (found.variance) this.variances.set(found.variance.id, found.variance);
        for (const e of found.exceptions) this.exceptions.set(e.id, e);
        return found.recon;
      }
    }
    const matchingRecons = Array.from(this.reconciliations.values()).filter(
      (r) =>
        r.caseId === caseId ||
        r.claimId === caseId ||
        r.id === caseId ||
        r.remittanceId === caseId,
    );
    const recon = matchingRecons[matchingRecons.length - 1];
    if (!recon) {
      throw new NotFoundException(`No reconciliation found for case ${caseId}.`);
    }
    return recon;
  }
}
