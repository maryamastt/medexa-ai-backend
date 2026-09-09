import { Injectable, Inject, Optional, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, IsNull, In, Repository } from 'typeorm';
import { SqsClient } from '../../infrastructure/queue/sqs.client';
import { Coverage } from '../encounters/entities/coverage.entity';
import { Visit } from '../encounters/entities/visit.entity';
import { PayerAdapterFactory } from './adapters/payer-adapter.factory';
import { MOCK_SCENARIOS } from './adapters/mock-payer.adapter';
import { PayerBenefitDetails, PayerLookupPayload } from './adapters/payer-adapter';
import { EligibilityError } from './eligibility.error';
import { persistVisitEligibilityState } from './services/eligibility-outcome-sync';
import {
  AuthenticatedUser, ELIGIBILITY_CHECK_TYPES, EligibilityCheckDecision, EligibilityCheckResult,
  EligibilityCheckType, EligibilityOutcome, EligibilityProcessingStatus, NetworkStatus, VisitType,
} from './eligibility.types';
import { EligibilityBenefit } from './entities/eligibility-benefit.entity';
import { EligibilityBypass } from './entities/eligibility-bypass.entity';
import { EligibilityCandidate } from './entities/eligibility-candidate.entity';
import { EligibilityCheckItem } from './entities/eligibility-check-item.entity';
import { EligibilityCheck } from './entities/eligibility-check.entity';
import { EligibilityReview } from './entities/eligibility-review.entity';
import { EligibilityRoutingIntent } from './entities/eligibility-routing-intent.entity';
import { ELIGIBILITY_QA_PAYER_SCENARIO_BY_PLAN_MARKER } from './qa/eligibility-qa-scenarios';
import {
  buildCoverageEligibilityRequest, buildCoverageEligibilityResponse, FhirBenefitInput,
  validateEligibilityFhir,
} from './fhir/eligibility-fhir';
import { EligibilityRules } from './services/eligibility-rules';
import {
  EligibilityDownstreamHandoffResult,
  EligibilityDownstreamHandoffService,
} from './services/eligibility-downstream-handoff.service';
import { isDemoRunEnabled } from '../demo_run/demo-run.constants';
import { resolveDemoPayerScenario } from '../demo_run/profiles/demo-patient-profiles';
import { DemoRunService } from '../demo_run/demo-run.service';
import { EventBridgeClientService } from '../../infrastructure/events/eventbridge.client';

const QA_ENVIRONMENTS = new Set(['qa', 'demo', 'development', 'test']);

export interface EligibilityOperationResult extends EligibilityResultDto {
  idempotentReplay: boolean;
  downstreamHandoff?: EligibilityDownstreamHandoffResult | null;
}

export interface EligibilityResultDto {
  id: string;
  operationId?: string | null;
  visitId: string;
  department: string;
  caseId: string | null;
  downstreamHandoff?: EligibilityDownstreamHandoffResult | null;
  outcome: EligibilityOutcome;
  processingStatus: EligibilityProcessingStatus;
  readinessScore: number;
  scoreFactors: import('./eligibility.types').EligibilityScoreFactor[];
  confidenceScore: number;
  verificationMethod: string;
  payerStatedReason: string | null;
  network: NetworkStatus;
  coverageInForce: { from: string | null; to: string | null };
  deductible: { amount: string | null; remainingAmount: string | null; currency: 'AED' };
  authRequired: boolean | null;
  referralRequired: boolean | null;
  uncertainFields: string[];
  explanation: string;
  advisoryContext: Record<string, unknown>;
  checks: Array<{ type: EligibilityCheckType; result: EligibilityCheckResult; rule: string; evidence: Record<string, unknown>; failureReason: string | null }>;
  candidates: Array<{ id: string; reference: string; label: string; metadata: Record<string, unknown> }>;
  retry: Record<string, unknown> | null;
  fhir: Record<string, unknown>;
  requestedAt: string | null;
  completedAt: string | null;
  source: string;
  bypass?: Record<string, unknown> | null;
}

@Injectable()
export class EligibilityService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly adapters: PayerAdapterFactory,
    private readonly rules: EligibilityRules,
    private readonly queue: SqsClient,
    @InjectRepository(Visit) private readonly visits: Repository<Visit>,
    @InjectRepository(EligibilityCheck) private readonly checks: Repository<EligibilityCheck>,
    @InjectRepository(EligibilityCheckItem) private readonly items: Repository<EligibilityCheckItem>,
    @InjectRepository(EligibilityBenefit) private readonly benefitsRepo: Repository<EligibilityBenefit>,
    @InjectRepository(EligibilityCandidate) private readonly candidates: Repository<EligibilityCandidate>,
    @InjectRepository(EligibilityBypass) private readonly bypasses: Repository<EligibilityBypass>,
    @InjectRepository(EligibilityReview) private readonly reviews: Repository<EligibilityReview>,
    @Optional() private readonly downstreamHandoff?: EligibilityDownstreamHandoffService,
    @Optional() @Inject(forwardRef(() => DemoRunService)) private readonly demoRun?: DemoRunService,
    @Optional() private readonly events?: EventBridgeClientService,
  ) {}

  status() {
    return { module: 'eligibility', status: 'active', deterministic: true, outcomes: Object.values(EligibilityOutcome) };
  }

  qaScenariosEnabled(): boolean {
    const environment = (this.config.get<string>('DEPLOYMENT_ENVIRONMENT') ?? process.env.DEPLOYMENT_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development').toLowerCase();
    const qa = (this.config.get<string>('ELIGIBILITY_QA_MODE') ?? process.env.ELIGIBILITY_QA_MODE ?? 'false').toLowerCase() === 'true';
    return QA_ENVIRONMENTS.has(environment) && this.adapters.provider === 'mock' && qa;
  }

  scenarioAllowed(requested: string | undefined, visit: Visit): string {
    if (isDemoRunEnabled()) {
      const demoScenario = resolveDemoPayerScenario(visit.patient?.emiratesId);
      if (demoScenario && MOCK_SCENARIOS.has(demoScenario)) return demoScenario;
    }
    if (!this.qaScenariosEnabled()) return 'eligible';
    const marker = 'MEDEXA-QA-SCENARIO-';
    const planName = visit.coverage?.planName ?? '';
    if (planName.startsWith(marker)) {
      return ELIGIBILITY_QA_PAYER_SCENARIO_BY_PLAN_MARKER[
        planName.slice(marker.length).toUpperCase()
      ] ?? 'eligible';
    }
    const value = (requested ?? '').trim().toLowerCase();
    return MOCK_SCENARIOS.has(value) ? value : 'eligible';
  }

  async run(
    tenantId: string,
    visitId: string,
    actor: AuthenticatedUser,
    scenario?: string,
    idempotencyKey?: string,
    request: { force?: boolean; reason?: string } = {},
  ): Promise<EligibilityOperationResult> {
    const forceReason = request.reason?.trim() ?? '';
    if (request.force && !forceReason) {
      throw new EligibilityError(
        'DOMAIN_RULE_VIOLATION', 'A reason is required when force is true.',
      );
    }
    const operation = await this.dataSource.transaction(async (manager) => {
      await this.lockVisit(manager, tenantId, visitId);
      const visit = await this.getVisit(tenantId, visitId, manager);
      if (!visit.coverage) {
        throw new EligibilityError(
          'DOMAIN_RULE_VIOLATION', 'Coverage is required to run Eligibility.',
        );
      }
      const checkRepository = manager.getRepository(EligibilityCheck);
      if (idempotencyKey) {
        const existing = await checkRepository.findOne({ where: { tenantId, visitId, idempotencyKey } });
        if (existing) return { ...(await this.mapResult(existing, manager)), idempotentReplay: true };
      }
      const current = await checkRepository.findOne({
        where: { tenantId, visitId, isCurrent: true },
        order: { createdAt: 'DESC', id: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (this.adapters.provider === 'edch' && current?.outcome === EligibilityOutcome.PENDING && !request.force) {
        return { ...(await this.mapResult(current, manager)), idempotentReplay: true };
      }
      if (
        request.force
        && current?.outcome === EligibilityOutcome.PENDING
        && current.retryMetadata?.['manualRetry'] === true
        && retryStillInFlight(current.retryMetadata)
      ) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION',
          'A forced Eligibility retry is already within its retry window.',
        );
      }
      return this.executeRun(
        manager,
        visit,
        actor,
        scenario,
        idempotencyKey ?? null,
        request.force ? forceReason : null,
      );
    });
    if (operation.idempotentReplay) return operation;
    await this.enqueueEdch(operation, tenantId, visitId);
    const withHandoff = await this.attachDownstreamHandoff(tenantId, visitId, actor, operation);
    await this.publishCompletion(tenantId, visitId, withHandoff);
    await this.runDemoBootstrap(tenantId, visitId, withHandoff);
    return withHandoff;
  }

  async current(tenantId: string, visitId: string): Promise<EligibilityResultDto> {
    await this.getVisit(tenantId, visitId);
    const check = await this.checks.findOne({
      where: { tenantId, visitId, isCurrent: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (!check) throw new EligibilityError('NOT_FOUND', 'No Eligibility result exists for this Visit.', 404);
    return this.mapResult(check);
  }

  async history(tenantId: string, visitId: string): Promise<EligibilityResultDto[]> {
    await this.getVisit(tenantId, visitId);
    const rows = await this.checks.find({
      where: { tenantId, visitId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return Promise.all(rows.map((row) => this.mapResult(row)));
  }

  async benefits(tenantId: string, visitId: string): Promise<Array<Record<string, unknown>>> {
    await this.getVisit(tenantId, visitId);
    const current = await this.checks.findOne({
      where: { tenantId, visitId, isCurrent: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (!current) throw new EligibilityError('NOT_FOUND', 'No Eligibility result exists for this Visit.', 404);
    const benefits = await this.benefitsRepo.find({ where: { tenantId, eligibilityCheckId: current.id }, order: { createdAt: 'ASC' } });
    if (!benefits.length && canonicalSource(current.source) === 'RULES_ONLY') {
      throw new EligibilityError(
        'NOT_FOUND', 'No payer benefit detail exists for this Eligibility result.', 404,
      );
    }
    return benefits.map(mapBenefit);
  }

  async resolve(
    tenantId: string,
    visitId: string,
    candidateId: string,
    actor: AuthenticatedUser,
    note: string,
    ifMatch?: string,
  ): Promise<EligibilityResultDto> {
    const result = await this.dataSource.transaction(async (manager) => {
      await this.lockVisit(manager, tenantId, visitId);
      const visit = await this.getVisit(tenantId, visitId, manager);
      const check = await manager.getRepository(EligibilityCheck).findOne({
        where: { tenantId, visitId, isCurrent: true },
        order: { createdAt: 'DESC', id: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!check) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION', 'The current result is not ambiguous.',
        );
      }
      if (!ifMatch || normalizeIfMatch(ifMatch) !== check.id) {
        throw new EligibilityError(
          'PRECONDITION_FAILED', 'If-Match does not identify the current Eligibility result.', 412,
        );
      }
      if (check.outcome !== EligibilityOutcome.AMBIGUOUS) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION', 'The current result is not ambiguous.',
        );
      }
      const candidate = await manager.getRepository(EligibilityCandidate).findOne({ where: { id: candidateId, tenantId, eligibilityCheckId: check.id } });
      if (!candidate) {
        throw new EligibilityError(
          'VALIDATION_FAILED', 'The candidate does not belong to this result.',
        );
      }
      const decisions = candidateDecisionSnapshot(candidate.metadata);
      if (!decisions) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION',
          'The selected payer candidate cannot be resolved safely; run a new Eligibility verification.',
        );
      }
      const outcome = this.rules.outcome(decisions);
      const { score, factors } = this.rules.score(decisions);
      const pendingFields = decisions
        .filter((item) => item.result === EligibilityCheckResult.PENDING)
        .map((item) => item.type);
      const checkRepository = manager.getRepository(EligibilityCheck);
      const itemRepository = manager.getRepository(EligibilityCheckItem);
      await checkRepository.update({ tenantId, visitId, isCurrent: true }, { isCurrent: false });
      const now = new Date();
      const resolved = checkRepository.create({
        ...check,
        id: randomUUID(),
        outcome, status: processingStatus(outcome),
        resolvedBy: actor.id, resolutionNote: note, readinessScore: score, confidenceScore: score / 100,
        scoreFactors: factors, uncertainFields: pendingFields, missingInformation: pendingFields,
        payerStatedReason: decisions.find((item) => item.failureReason)?.failureReason ?? '',
        completedAt: outcome === EligibilityOutcome.PENDING ? null : now,
        explanation: `Reviewer selected a payer candidate; deterministic checks produced ${outcome}.`,
        recommendation: recommendation(outcome),
        operationId: randomUUID(), idempotencyKey: null, isCurrent: true,
        requestedAt: now, createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      });
      await checkRepository.save(resolved);
      await itemRepository.save(decisions.map((item) => itemRepository.create({
        id: randomUUID(),
        tenantId,
        eligibilityCheckId: resolved.id,
        checkType: item.type,
        result: item.result,
        ruleText: item.rule,
        evidence: { ...item.evidence, candidateToken: candidate.id },
        failureReason: item.failureReason ?? '',
        createdBy: actor.id,
        updatedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })));
      visit.eligibilityState = persistVisitEligibilityState(outcome) as EligibilityOutcome;
      visit.eligibilityReference = resolved.id;
      await manager.getRepository(Visit).save(visit);
      await manager.getRepository(EligibilityReview).update(
        { tenantId, eligibilityCheckId: check.id, status: 'OPEN' },
        { status: 'RESOLVED', reviewerId: actor.id, decision: 'ACCEPT', resolvedAt: now },
      );
      await this.refreshFhir(resolved, visit, manager);
      await this.createRouting(manager, visit, resolved);
      return this.mapResult(resolved, manager);
    });
    const withHandoff = await this.attachDownstreamHandoff(tenantId, visitId, actor, result);
    await this.publishCompletion(tenantId, visitId, withHandoff);
    return withHandoff;
  }

  async bypass(
    tenantId: string,
    visitId: string,
    justification: string,
    actor: AuthenticatedUser,
    authorizedBy = actor.id,
    requestedVisitType: VisitType = VisitType.EMERGENCY,
  ): Promise<EligibilityResultDto> {
    if (authorizedBy !== actor.id) {
      throw new EligibilityError(
        'DOMAIN_RULE_VIOLATION', 'authorizedBy must identify the authenticated actor.',
      );
    }
    if (requestedVisitType !== VisitType.EMERGENCY) {
      throw new EligibilityError(
        'DOMAIN_RULE_VIOLATION', 'Eligibility bypass is limited to emergency Visits.',
      );
    }
    const bypassResult = await this.dataSource.transaction(async (manager) => {
      await this.lockVisit(manager, tenantId, visitId);
      const visit = await this.getVisit(tenantId, visitId, manager);
      if (visit.visitType !== VisitType.EMERGENCY) {
        throw new EligibilityError(
          'DOMAIN_RULE_VIOLATION', 'Eligibility bypass is limited to emergency Visits.',
        );
      }
      if (justification.trim().length < 5) {
        throw new EligibilityError(
          'VALIDATION_FAILED', 'A meaningful bypass justification is required.',
        );
      }
      const open = await manager.getRepository(EligibilityBypass).findOne({ where: { tenantId, visitId, reconciledAt: IsNull() } });
      if (open) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION', 'An unreconciled bypass already exists.',
        );
      }
      await manager.getRepository(EligibilityCheck).update({ tenantId, visitId, isCurrent: true }, { isCurrent: false });
      const now = new Date();
      const check = manager.getRepository(EligibilityCheck).create({
        id: randomUUID(),
        tenantId, visitId, coverageId: visit.coverageId, caseId: null, department: visit.department,
        outcome: EligibilityOutcome.BYPASSED, status: EligibilityProcessingStatus.COMPLETED,
        verificationMethod: 'emergency-bypass', networkStatus: NetworkStatus.UNKNOWN,
        effectiveFrom: null, effectiveTo: null, deductibleAed: null, deductibleRemainingAed: null,
        referralRequired: null, authRequired: null, uncertainFields: [], confidenceScore: 1,
        missingInformation: [], explanation: 'Emergency care was authorized before payer verification.',
        payerStatedReason: '', source: 'RULES_ONLY', readinessScore: 100,
        scoreFactors: ELIGIBILITY_CHECK_TYPES.map((type) => ({ check: type, result: EligibilityCheckResult.PENDING, weight: 0 })),
        recommendation: 'Retrospective Eligibility reconciliation required.', retryMetadata: {},
        requestedCptCode: visit.requestedCptCode, serviceDescription: visit.serviceDescription,
        benefitCategory: visit.benefitCategory, advisoryContext: {}, fhirRequestProjection: {}, fhirProjection: {},
        fhirCoverageEligibilityResponseId: null, operationId: randomUUID(), idempotencyKey: null,
        isCurrent: true, resolvedBy: null, resolutionNote: '', requestedAt: now, completedAt: now,
        createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      });
      await manager.getRepository(EligibilityCheck).save(check);
      const pendingItems = ELIGIBILITY_CHECK_TYPES.map((type) => manager.getRepository(EligibilityCheckItem).create({
        id: randomUUID(),
        tenantId, eligibilityCheckId: check.id, checkType: type, result: EligibilityCheckResult.PENDING,
        ruleText: 'emergency_bypass', evidence: {}, failureReason: 'Retrospective payer verification required.',
        createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      }));
      await manager.getRepository(EligibilityCheckItem).save(pendingItems);
      await this.refreshFhir(check, visit, manager);
      const bypass = manager.getRepository(EligibilityBypass).create({
        id: randomUUID(),
        tenantId, visitId, bypassCheckId: check.id, justification: justification.trim(), authorizedBy: actor.id,
        bypassedAt: now, reconciledAt: null, reconciliationCheckId: null, financialDisposition: '', financialNote: '',
        createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      });
      await manager.getRepository(EligibilityBypass).save(bypass);
      visit.eligibilityState = persistVisitEligibilityState(EligibilityOutcome.BYPASSED) as EligibilityOutcome;
      visit.bypassReason = justification.trim();
      // WP-168: Visit stores the EligibilityCheck id that authorized progression.
      visit.eligibilityReference = check.id;
      await manager.getRepository(Visit).save(visit);
      await this.createRouting(manager, visit, check);
      return this.mapResult(check, manager);
    });
    return this.attachDownstreamHandoff(tenantId, visitId, actor, bypassResult);
  }

  async reconcile(tenantId: string, visitId: string, actor: AuthenticatedUser, scenario?: string): Promise<EligibilityOperationResult> {
    const operation = await this.dataSource.transaction(async (manager) => {
      await this.lockVisit(manager, tenantId, visitId);
      const visit = await this.getVisit(tenantId, visitId, manager);
      const bypass = await manager.getRepository(EligibilityBypass).findOne({ where: { tenantId, visitId, reconciledAt: IsNull() }, order: { bypassedAt: 'DESC' } });
      if (!bypass) {
        throw new EligibilityError(
          'INVALID_STATE_TRANSITION', 'No open Eligibility bypass exists.',
        );
      }
      const operation = await this.executeRun(manager, visit, actor, scenario, null);
      if (operation.outcome !== EligibilityOutcome.PENDING) {
        bypass.reconciledAt = new Date();
        bypass.reconciliationCheckId = operation.id;
        await manager.getRepository(EligibilityBypass).save(bypass);
        visit.bypassReconciledAt = bypass.reconciledAt;
        await manager.getRepository(Visit).save(visit);
      }
      const check = await manager.getRepository(EligibilityCheck).findOne({
        where: { tenantId, id: operation.id },
      });
      return check
        ? { ...(await this.mapResult(check, manager)), idempotentReplay: false }
        : operation;
    });
    await this.enqueueEdch(operation, tenantId, visitId);
    const withHandoff = await this.attachDownstreamHandoff(tenantId, visitId, actor, operation);
    await this.publishCompletion(tenantId, visitId, withHandoff);
    if (operation.outcome !== EligibilityOutcome.PENDING) {
      await this.events?.putEvent('bypass.reconciled', {
        tenantId, visitId, eligibilityCheckId: operation.id, outcome: operation.outcome,
      });
    }
    await this.runDemoBootstrap(tenantId, visitId, withHandoff);
    return withHandoff;
  }

  async reviewerInbox(tenantId: string): Promise<Array<Record<string, unknown>>> {
    const rows = await this.reviews.find({ where: { tenantId, status: 'OPEN' }, order: { priority: 'DESC', createdAt: 'ASC' } });
    if (!rows.length) return [];
    const visitIds = [...new Set(rows.map((row) => row.visitId))];
    const checkIds = [...new Set(rows.map((row) => row.eligibilityCheckId))];
    const [visitRows, checkRows] = await Promise.all([
      this.visits.find({ where: { tenantId, id: In(visitIds) } }),
      this.checks.find({ where: { tenantId, id: In(checkIds) } }),
    ]);
    const visitsById = new Map(visitRows.map((item) => [item.id, item]));
    const checksById = new Map(checkRows.map((item) => [item.id, item]));
    return rows.map((row) => {
      const visit = visitsById.get(row.visitId);
      const check = checksById.get(row.eligibilityCheckId);
      return {
        ...mapReview(row),
        department: visit?.department ?? check?.department ?? null,
        serviceDate: visit?.registeredOn ?? null,
        coverageId: visit?.coverageId ?? check?.coverageId ?? null,
      };
    });
  }

  async resolveReview(tenantId: string, reviewId: string, actor: AuthenticatedUser, decision: string, explanation: string): Promise<Record<string, unknown>> {
    const review = await this.reviews.findOne({ where: { tenantId, id: reviewId } });
    if (!review) throw new EligibilityError('REVIEW_NOT_FOUND', 'Review not found.', 404);
    Object.assign(review, { status: 'RESOLVED', decision, explanation, reviewerId: actor.id, resolvedAt: new Date() });
    return mapReview(await this.reviews.save(review));
  }

  private async executeRun(
    manager: EntityManager,
    visit: Visit,
    actor: AuthenticatedUser,
    scenario: string | undefined,
    idempotencyKey: string | null,
    manualRetryReason: string | null = null,
  ): Promise<EligibilityOperationResult> {
    const operationId = randomUUID();
    const coverage = visit.coverage as Coverage;
    const payload: PayerLookupPayload = {
      patient: { fullName: visit.patient.fullName, emiratesId: visit.patient.emiratesId, dateOfBirth: visit.patient.dateOfBirth, gender: visit.patient.gender },
      insurance: {
        payerId: coverage.payerId, memberId: coverage.memberId, policyNumber: coverage.policyNumber ?? '', networkId: coverage.networkStatus,
        effectiveDate: coverage.effectiveFrom, expiryDate: coverage.effectiveTo,
        deductibleAmount: coverage.deductibleAed, deductibleRemainingAmount: coverage.deductibleRemainingAed,
        referralRequired: coverage.referralRequired,
      },
      dateOfService: visit.registeredOn, services: [visit.requestedCptCode],
    };
    let payer;
    try {
      payer = await this.adapters.get().lookup(payload, operationId, this.scenarioAllowed(scenario, visit));
    } catch {
      throw new EligibilityError(
        'DEPENDENCY_UNAVAILABLE', 'The payer Eligibility service is unavailable.', 503,
      );
    }
    const decisions = this.rules.evaluate(visit, payer);
    const outcome = this.rules.outcome(decisions);
    const { score, factors } = this.rules.score(decisions);
    const record = payer.records.length === 1 ? payer.records[0] : null;
    const benefit = record?.benefitDetails ?? {};
    const uncertain = [...(benefit.uncertainFields ?? [])];
    if (payer.records.length > 1) uncertain.push('payerCandidate');
    const previous = await manager.getRepository(EligibilityCheck).findOne({
      where: { tenantId: visit.tenantId, visitId: visit.id, isCurrent: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const retry = outcome === EligibilityOutcome.PENDING
      ? {
          ...retryMetadata(previous, payer.errorCode),
          ...(manualRetryReason ? { manualRetry: true } : {}),
        }
      : {};
    const requestFhir = buildCoverageEligibilityRequest({
      patientFhirId: visit.patient.fhirPatientId ?? visit.patientId,
      coverageFhirId: coverage.fhirCoverageId ?? coverage.id,
      visitId: visit.id, department: visit.department, serviceDate: visit.registeredOn,
      facilityId: visit.facilityId, items: [{ code: visit.requestedCptCode, display: visit.serviceDescription }],
    });
    this.assertFhir(requestFhir);
    const fhirBenefits = record ? [toFhirBenefit(visit, benefit)] : [];
    const responseFhir = buildCoverageEligibilityResponse({
      requestFhirId: String(requestFhir.id), visitId: visit.id, department: visit.department, outcome,
      patientFhirId: visit.patient.fhirPatientId ?? visit.patientId,
      coverageFhirId: coverage.fhirCoverageId ?? coverage.id, networkStatus: coverage.networkStatus,
      authRequired: benefit.authRequired, referralRequired: benefit.referralRequired,
      effectiveFrom: record?.coverageEffectiveFrom, effectiveTo: record?.coverageEffectiveTo,
      deductibleAed: benefit.deductibleAmount, deductibleRemainingAed: benefit.deductibleRemainingAmount,
      checks: decisions, benefits: fhirBenefits, verificationMethod: `${this.adapters.provider}:deterministic`,
    });
    this.assertFhir(responseFhir);
    await manager.getRepository(EligibilityCheck).update({ tenantId: visit.tenantId, visitId: visit.id, isCurrent: true }, { isCurrent: false });
    const now = new Date();
    const check = manager.getRepository(EligibilityCheck).create({
      id: randomUUID(),
      tenantId: visit.tenantId, visitId: visit.id, coverageId: coverage.id, caseId: null, department: visit.department,
      outcome, status: processingStatus(outcome), verificationMethod: `${this.adapters.provider}:deterministic`,
      networkStatus: coverage.networkStatus, effectiveFrom: record?.coverageEffectiveFrom ?? null,
      effectiveTo: record?.coverageEffectiveTo ?? null, deductibleAed: benefit.deductibleAmount ?? null,
      deductibleRemainingAed: benefit.deductibleRemainingAmount ?? null, referralRequired: benefit.referralRequired ?? null,
      authRequired: benefit.authRequired ?? null, uncertainFields: uncertain, confidenceScore: score / 100,
      missingInformation: uncertain, explanation: `Deterministic eligibility checks produced ${outcome}.`,
      payerStatedReason: payer.errorMessage ?? decisions.find((item) => item.failureReason)?.failureReason ?? '',
      source: this.adapters.provider === 'mock' ? 'MOCK' : 'PAYER_REALTIME', readinessScore: score,
      scoreFactors: factors, recommendation: recommendation(outcome), retryMetadata: retry,
      requestedCptCode: visit.requestedCptCode, serviceDescription: visit.serviceDescription,
      benefitCategory: visit.benefitCategory, advisoryContext: {
        abstained: true,
        reason: 'deterministic_fallback',
        ...(manualRetryReason ? { manualRetry: { forced: true, reason: manualRetryReason } } : {}),
      },
      fhirRequestProjection: requestFhir, fhirProjection: responseFhir,
      fhirCoverageEligibilityResponseId: String(responseFhir.id), operationId, idempotencyKey,
      isCurrent: true, resolvedBy: null, resolutionNote: '', requestedAt: now,
      completedAt: outcome === EligibilityOutcome.PENDING ? null : now,
      createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
    });
    await manager.getRepository(EligibilityCheck).save(check);
    await manager.getRepository(EligibilityCheckItem).save(decisions.map((item) => manager.getRepository(EligibilityCheckItem).create({
      id: randomUUID(),
      tenantId: visit.tenantId, eligibilityCheckId: check.id, checkType: item.type, result: item.result,
      ruleText: item.rule, evidence: item.evidence, failureReason: item.failureReason ?? '',
       createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
    })));
    if (record) {
      await manager.getRepository(EligibilityBenefit).save(manager.getRepository(EligibilityBenefit).create({
        id: randomUUID(),
        tenantId: visit.tenantId, eligibilityCheckId: check.id, category: visit.benefitCategory || 'general',
        covered: benefit.covered === true, copayAed: benefit.copayAmount ?? null,
        coinsurancePct: benefit.coinsurancePercentage ?? null, limitAed: benefit.annualLimit ?? null,
        remainingAed: benefit.remainingAmount ?? null, note: 'Payer benefit snapshot',
        sourceReference: benefit.sourceReference ?? payer.referenceId,
         createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      }));
    }
    if (payer.records.length > 1) {
      await manager.getRepository(EligibilityCandidate).save(payer.records.map((candidateRecord, index) => manager.getRepository(EligibilityCandidate).create({
        id: randomUUID(),
        tenantId: visit.tenantId, eligibilityCheckId: check.id, reference: `${payer.referenceId}:${index + 1}`,
        label: `Payer candidate ${index + 1}`,
        metadata: {
          candidateIndex: index + 1,
          decisions: this.rules.evaluate(visit, { ...payer, records: [candidateRecord] }),
        },
         createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now,
      })));
    }
    await this.createRouting(manager, visit, check);
    visit.eligibilityState = persistVisitEligibilityState(outcome) as EligibilityOutcome;
    // WP-168: store the department-scoped EligibilityCheck id on the Visit for
    // audit and later Case/Claim handoff (not a payer cache key).
    visit.eligibilityReference = check.id;
    await manager.getRepository(Visit).save(visit);
    return { ...(await this.mapResult(check, manager)), idempotentReplay: false };
  }

  private async createRouting(manager: EntityManager, visit: Visit, check: EligibilityCheck): Promise<void> {
    const [route, status, reason] = routing(check);
    const now = new Date();
    await manager.getRepository(EligibilityRoutingIntent).save(manager.getRepository(EligibilityRoutingIntent).create({
      id: randomUUID(),
      tenantId: visit.tenantId, visitId: visit.id, eligibilityCheckId: check.id, route, status, reason,
      metadata: { outcome: check.outcome },
      createdBy: '', updatedBy: '', createdAt: now, updatedAt: now,
    }));
    if ([EligibilityOutcome.NOT_ELIGIBLE, EligibilityOutcome.AMBIGUOUS].includes(check.outcome)) {
      const failed = await manager.getRepository(EligibilityCheckItem).find({
        where: { tenantId: visit.tenantId, eligibilityCheckId: check.id, result: EligibilityCheckResult.FAIL },
      });
      await manager.getRepository(EligibilityReview).save(manager.getRepository(EligibilityReview).create({
        id: randomUUID(),
        tenantId: visit.tenantId, visitId: visit.id, eligibilityCheckId: check.id,
        reason: failed.length ? `Failed checks: ${failed.map((item) => item.checkType).join(', ')}` : 'Candidate ambiguity requires resolution.',
        priority: check.outcome === EligibilityOutcome.NOT_ELIGIBLE ? 'HIGH' : 'NORMAL', status: 'OPEN',
        reviewerId: null, decision: '', explanation: check.explanation, resolvedAt: null,
        createdBy: '', updatedBy: '', createdAt: now, updatedAt: now,
      }));
    }
  }

  private async getVisit(tenantId: string, visitId: string, manager?: EntityManager): Promise<Visit> {
    const repository = manager?.getRepository(Visit) ?? this.visits;
    const visit = await repository.findOne({ where: { tenantId, id: visitId }, relations: { patient: true, coverage: { payer: true } } });
    if (!visit) throw new EligibilityError('VISIT_NOT_FOUND', 'The Visit was not found.', 404);
    return visit;
  }

  private async lockVisit(manager: EntityManager, tenantId: string, visitId: string): Promise<void> {
    const visit = await manager.getRepository(Visit).findOne({
      where: { tenantId, id: visitId },
      select: { id: true },
      lock: { mode: 'pessimistic_write' },
    });
    if (!visit) throw new EligibilityError('VISIT_NOT_FOUND', 'The Visit was not found.', 404);
  }

  private async mapResult(check: EligibilityCheck, manager?: EntityManager): Promise<EligibilityResultDto> {
    const itemRepository = manager?.getRepository(EligibilityCheckItem) ?? this.items;
    const candidateRepository = manager?.getRepository(EligibilityCandidate) ?? this.candidates;
    const bypassRepository = manager?.getRepository(EligibilityBypass) ?? this.bypasses;
    const [items, candidates, bypasses] = await Promise.all([
      itemRepository.find({ where: { tenantId: check.tenantId, eligibilityCheckId: check.id }, order: { createdAt: 'ASC' } }),
      candidateRepository.find({ where: { tenantId: check.tenantId, eligibilityCheckId: check.id }, order: { createdAt: 'ASC' } }),
      bypassRepository.find({
        where: { tenantId: check.tenantId, visitId: check.visitId },
        order: { bypassedAt: 'DESC' },
      }),
    ]);
    const bypass = bypasses.find((item) =>
      item.bypassCheckId === check.id
      || item.reconciliationCheckId === check.id
      || (check.isCurrent && item.reconciledAt === null));
    return {
      id: check.id, visitId: check.visitId, department: check.department, caseId: check.caseId,
      operationId: check.operationId,
      outcome: check.outcome, processingStatus: check.status, readinessScore: check.readinessScore,
      scoreFactors: check.scoreFactors, confidenceScore: check.confidenceScore,
      verificationMethod: check.verificationMethod, payerStatedReason: check.payerStatedReason || null,
      network: check.networkStatus, coverageInForce: { from: check.effectiveFrom, to: check.effectiveTo },
      deductible: { amount: check.deductibleAed, remainingAmount: check.deductibleRemainingAed, currency: 'AED' },
      authRequired: check.authRequired, referralRequired: check.referralRequired,
      uncertainFields: check.uncertainFields, explanation: check.explanation, advisoryContext: check.advisoryContext,
      checks: items.map((item) => ({ type: item.checkType, result: item.result, rule: item.ruleText, evidence: item.evidence, failureReason: item.failureReason || null })),
      candidates: candidates.map((item) => ({ id: item.id, reference: item.reference, label: item.label, metadata: item.metadata })),
      retry: Object.keys(check.retryMetadata).length ? check.retryMetadata : null,
      fhir: check.fhirProjection, requestedAt: check.requestedAt?.toISOString() ?? null,
      completedAt: check.completedAt?.toISOString() ?? null, source: check.source,
      bypass: bypass ? mapBypass(
        bypass,
        bypass.reconciliationCheckId === check.id ? check.outcome : null,
      ) : null,
    };
  }

  private async refreshFhir(check: EligibilityCheck, visit: Visit, manager: EntityManager): Promise<void> {
    const items = await manager.getRepository(EligibilityCheckItem).find({ where: { tenantId: check.tenantId, eligibilityCheckId: check.id } });
    const benefits = await manager.getRepository(EligibilityBenefit).find({ where: { tenantId: check.tenantId, eligibilityCheckId: check.id } });
    const decisions: EligibilityCheckDecision[] = items.map((item) => ({
      type: item.checkType, result: item.result, rule: item.ruleText, evidence: item.evidence, failureReason: item.failureReason || null,
    }));
    const request = Object.keys(check.fhirRequestProjection).length ? check.fhirRequestProjection : buildCoverageEligibilityRequest({
      patientFhirId: visit.patient.fhirPatientId ?? visit.patientId,
      coverageFhirId: visit.coverage?.fhirCoverageId ?? visit.coverageId ?? 'self-pay', visitId: visit.id,
      department: visit.department, serviceDate: visit.registeredOn, facilityId: visit.facilityId,
      items: [{ code: visit.requestedCptCode, display: visit.serviceDescription }],
    });
    const response = buildCoverageEligibilityResponse({
      requestFhirId: String(request.id), visitId: visit.id, department: visit.department, outcome: check.outcome,
      patientFhirId: visit.patient.fhirPatientId ?? visit.patientId,
      coverageFhirId: visit.coverage?.fhirCoverageId ?? visit.coverageId,
      networkStatus: check.networkStatus, authRequired: check.authRequired, referralRequired: check.referralRequired,
      effectiveFrom: check.effectiveFrom, effectiveTo: check.effectiveTo, deductibleAed: check.deductibleAed,
      deductibleRemainingAed: check.deductibleRemainingAed, checks: decisions,
      benefits: benefits.map((item) => ({ category: item.category, covered: item.covered, copayAed: item.copayAed, coinsurancePct: item.coinsurancePct, limitAed: item.limitAed, remainingAed: item.remainingAed, note: item.note })),
      verificationMethod: check.verificationMethod, fhirId: check.fhirCoverageEligibilityResponseId ?? undefined,
    });
    this.assertFhir(request); this.assertFhir(response);
    check.fhirRequestProjection = request;
    check.fhirProjection = response;
    check.fhirCoverageEligibilityResponseId = String(response.id);
    await manager.getRepository(EligibilityCheck).save(check);
  }

  private async runDemoBootstrap(
    tenantId: string,
    visitId: string,
    result: EligibilityResultDto,
  ): Promise<void> {
    if (!this.demoRun?.enabled()) return;
    const visit = await this.getVisit(tenantId, visitId);
    const boot = await this.demoRun.onEligibilityCompleted({
      tenantId,
      visitId,
      eligibilityCheckId: result.id,
      outcome: result.outcome,
      emiratesId: visit.patient?.emiratesId,
    });
    if (boot.caseId && !result.caseId) {
      (result as EligibilityResultDto).caseId = boot.caseId;
    }
  }

  private async attachDownstreamHandoff<T extends EligibilityResultDto>(
    tenantId: string,
    visitId: string,
    actor: AuthenticatedUser,
    result: T,
  ): Promise<T & { downstreamHandoff: EligibilityDownstreamHandoffResult | null }> {
    const handoff = await this.runDownstreamHandoff(tenantId, visitId, actor, {
      id: result.id,
      outcome: result.outcome,
      authRequired: result.authRequired,
      department: result.department,
    });
    return {
      ...result,
      caseId: handoff?.caseId ?? result.caseId,
      downstreamHandoff: handoff,
    };
  }

  private async runDownstreamHandoff(
    tenantId: string,
    visitId: string,
    actor: AuthenticatedUser,
    check: {
      id: string;
      outcome: string;
      authRequired: boolean | null | undefined;
      department?: string;
    },
  ): Promise<EligibilityDownstreamHandoffResult | null> {
    if (!this.downstreamHandoff) return null;
    const visit = await this.getVisit(tenantId, visitId);
    const coverage = visit.coverage as Coverage | null;
    // Canonical Prisma Visit sync is mandatory; EligibilityError
    // CANONICAL_ELIGIBILITY_SYNC_FAILED must propagate (not swallowed as BLOCKED).
    return this.downstreamHandoff.execute({
      tenantId,
      visitId,
      eligibilityCheckId: check.id,
      outcome: check.outcome,
      department: check.department ?? visit.department,
      authRequired: check.authRequired ?? null,
      coverageId: visit.coverageId,
      payerId: coverage?.payerId ?? null,
      patientId: visit.patientId,
      facilityId: visit.facilityId,
      requestedCptCode: visit.requestedCptCode,
      serviceDescription: visit.serviceDescription,
      actorUserId: actor.id,
    });
  }

  private assertFhir(resource: Record<string, unknown>): void {
    const issues = validateEligibilityFhir(resource);
    if (issues.length) throw new EligibilityError('FHIR_VALIDATION_FAILED', 'The canonical FHIR projection failed structural validation.', 422, issues);
  }

  private async enqueueEdch(operation: EligibilityOperationResult, tenantId: string, visitId: string): Promise<void> {
    if (this.adapters.provider !== 'edch' || operation.idempotentReplay) return;
    await this.queue.enqueueAgentTask({
      kind: 'edch.eligibility.enquiry', tenantId, visitId,
      eligibilityCheckId: operation.id, operation: 'ELIGIBILITY',
    });
  }

  private async publishCompletion(
    tenantId: string,
    visitId: string,
    operation: EligibilityOperationResult | EligibilityResultDto,
  ): Promise<void> {
    if ('idempotentReplay' in operation && operation.idempotentReplay) return;
    await this.events?.putEvent(completionEvent(operation.outcome), {
      tenantId, visitId, eligibilityCheckId: operation.id, outcome: operation.outcome,
    });
  }
}

function processingStatus(outcome: EligibilityOutcome): EligibilityProcessingStatus {
  if (outcome === EligibilityOutcome.PENDING) return EligibilityProcessingStatus.CHECKING;
  if (outcome === EligibilityOutcome.AMBIGUOUS) return EligibilityProcessingStatus.AMBIGUOUS;
  return EligibilityProcessingStatus.COMPLETED;
}

function retryMetadata(previous: EligibilityCheck | null, errorCode: string | null): Record<string, unknown> {
  const previousAttempt = Number(previous?.retryMetadata?.attempt ?? 0);
  const attempt = previousAttempt + 1;
  const backoffSeconds = Math.min(30 * (2 ** (attempt - 1)), 1800);
  return { attempt, backoffSeconds, nextRetryAt: new Date(Date.now() + backoffSeconds * 1000).toISOString(), errorCode };
}

function completionEvent(outcome: EligibilityOutcome): string {
  return {
    [EligibilityOutcome.ELIGIBLE]: 'eligibility.passed',
    [EligibilityOutcome.NOT_ELIGIBLE]: 'eligibility.failed',
    [EligibilityOutcome.AMBIGUOUS]: 'eligibility.ambiguous',
    [EligibilityOutcome.PENDING]: 'eligibility.pending',
    [EligibilityOutcome.BYPASSED]: 'eligibility.passed',
  }[outcome];
}

function retryStillInFlight(metadata: Record<string, unknown>): boolean {
  const nextRetryAt = metadata['nextRetryAt'];
  if (typeof nextRetryAt !== 'string') return true;
  const retryAt = Date.parse(nextRetryAt);
  return Number.isNaN(retryAt) || retryAt > Date.now();
}

function candidateDecisionSnapshot(metadata: Record<string, unknown>): EligibilityCheckDecision[] | null {
  const value = metadata['decisions'];
  if (!Array.isArray(value) || value.length !== ELIGIBILITY_CHECK_TYPES.length) return null;
  const decisions: EligibilityCheckDecision[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const type = entry['type'];
    const result = entry['result'];
    const rule = entry['rule'];
    const evidence = entry['evidence'];
    const failureReason = entry['failureReason'];
    if (!ELIGIBILITY_CHECK_TYPES.includes(type as EligibilityCheckType)
      || !Object.values(EligibilityCheckResult).includes(result as EligibilityCheckResult)
      || typeof rule !== 'string'
      || !isRecord(evidence)
      || (failureReason !== null && typeof failureReason !== 'string')) return null;
    decisions.push({
      type: type as EligibilityCheckType,
      result: result as EligibilityCheckResult,
      rule,
      evidence,
      failureReason,
    });
  }
  if (new Set(decisions.map((item) => item.type)).size !== ELIGIBILITY_CHECK_TYPES.length) return null;
  return decisions;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalSource(value: string): 'PAYER_REALTIME' | 'CACHED' | 'RULES_ONLY' {
  if (value === 'PAYER_REALTIME') return 'PAYER_REALTIME';
  if (value === 'CACHED') return 'CACHED';
  return 'RULES_ONLY';
}

function normalizeIfMatch(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('W/\"') && trimmed.endsWith('\"')
    ? trimmed.slice(3, -1)
    : trimmed.startsWith('\"') && trimmed.endsWith('\"')
      ? trimmed.slice(1, -1)
      : trimmed;
}

function toFhirBenefit(visit: Visit, benefit: PayerBenefitDetails): FhirBenefitInput {
  return { category: visit.benefitCategory || 'general', covered: benefit.covered === true, copayAed: benefit.copayAmount, coinsurancePct: benefit.coinsurancePercentage, limitAed: benefit.annualLimit, remainingAed: benefit.remainingAmount };
}

function recommendation(outcome: EligibilityOutcome): string {
  return {
    [EligibilityOutcome.ELIGIBLE]: 'Eligibility is verified; progression is permitted.',
    [EligibilityOutcome.NOT_ELIGIBLE]: 'Do not proceed; reviewer action is required.',
    [EligibilityOutcome.AMBIGUOUS]: 'Do not proceed; select a payer candidate through human review.',
    [EligibilityOutcome.PENDING]: 'Do not proceed; retry payer verification.',
    [EligibilityOutcome.BYPASSED]: 'Retrospective Eligibility reconciliation required.',
  }[outcome];
}

function routing(check: EligibilityCheck): [string, string, string] {
  if (check.outcome === EligibilityOutcome.ELIGIBLE) return check.authRequired
    ? ['PREAUTH', 'READY', 'Authorization is required.'] : ['CLINICAL_BILLING', 'READY', 'Eligibility is verified.'];
  if ([EligibilityOutcome.NOT_ELIGIBLE, EligibilityOutcome.AMBIGUOUS].includes(check.outcome)) return ['HUMAN_REVIEW', 'WAITING_HUMAN', 'Eligibility needs reviewer action.'];
  if (check.outcome === EligibilityOutcome.PENDING) return ['RETRY', 'RETRY_SCHEDULED', 'Payer verification is pending.'];
  return ['EMERGENCY_CARE', 'READY', 'Emergency bypass is active.'];
}

function mapBenefit(item: EligibilityBenefit): Record<string, unknown> {
  return { id: item.id, category: item.category, covered: item.covered, copay: { amount: item.copayAed, currency: 'AED' }, coinsurancePct: item.coinsurancePct, limit: { amount: item.limitAed, currency: 'AED' }, remaining: { amount: item.remainingAed, currency: 'AED' }, note: item.note, sourceReference: item.sourceReference };
}

function mapBypass(
  item: EligibilityBypass,
  reconciledOutcome: EligibilityOutcome | null,
): Record<string, unknown> {
  return {
    justification: item.justification,
    authorizedBy: item.authorizedBy,
    bypassedAt: item.bypassedAt.toISOString(),
    reconciledAt: item.reconciledAt?.toISOString() ?? null,
    reconciledOutcome,
  };
}

function mapReview(item: EligibilityReview): Record<string, unknown> {
  return { id: item.id, visitId: item.visitId, eligibilityCheckId: item.eligibilityCheckId, reason: item.reason, priority: item.priority, status: item.status, decision: item.decision, explanation: item.explanation, reviewer: item.reviewerId, resolved_at: item.resolvedAt?.toISOString() ?? null, created_at: item.createdAt.toISOString() };
}
