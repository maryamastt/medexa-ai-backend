import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  makeDomainEvent,
  type PreauthAssessmentReadyPayload,
} from '../../../common/contracts/domain-events';
import {
  toRuleCitation,
  type AgentRecommendation,
  type RuleCitation,
} from '../../../common/contracts/api-objects';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { RuleLayerOutcome } from '../../rules/constants/rule-enums';
import { mergeAssessment } from '../domain/merge-assessment';
import { computeApprovalLikelihood } from '../domain/readiness-score';
import { CitationPersistenceService } from './citation-persistence.service';
import { ClinicalFactsService } from './clinical-facts.service';
import { DocumentGapService } from './document-gap.service';
import { MedicalNecessityService } from './medical-necessity.service';
import { PolicyLookupService } from './policy-lookup.service';
import { ReleaseGateService } from './release-gate.service';
import { CalibrationService } from './calibration.service';
import { PreauthMetricsService } from './preauth-metrics.service';
import { AssessmentHistoryService } from './assessment-history.service';
import { mapPreauthRecommendation } from '../mappers/preauth-api.mapper';

/**
 * WP-173 / §5.6 assessment orchestrator — imperative shell around pure merge.
 * Idempotent: one AuthorizationRequest per ServiceOrder (upsert).
 */
@Injectable()
export class AssessmentService {
  constructor(
    private readonly clinicalFacts: ClinicalFactsService,
    private readonly policyLookup: PolicyLookupService,
    private readonly medicalNecessity: MedicalNecessityService,
    private readonly documentGap: DocumentGapService,
    private readonly citations: CitationPersistenceService,
    private readonly releaseGate: ReleaseGateService,
    @Optional() private readonly prisma?: PrismaService,
    /**
     * Optional so every existing construction of this service — including the
     * suites that build it by hand — keeps working. Absent, the raw feature score
     * is reported exactly as before.
     */
    @Optional() private readonly calibration?: CalibrationService,
    @Optional() private readonly metrics?: PreauthMetricsService,
    @Optional() private readonly history?: AssessmentHistoryService,
  ) {}

  async assess(input: {
    tenantId: string;
    serviceOrderId: string;
    actor?: string;
    dryRun?: boolean;
    factsOverride?: Record<string, unknown>;
  }) {
    const actor = input.actor ?? 'system';
    const ctx = await this.clinicalFacts.loadOrderContext(
      input.tenantId,
      input.serviceOrderId,
    );

    if (input.factsOverride && Object.keys(input.factsOverride).length > 0) {
      ctx.facts = {
        ...ctx.facts,
        ...input.factsOverride,
        clinical: {
          ...(typeof ctx.facts.clinical === 'object' && ctx.facts.clinical
            ? (ctx.facts.clinical as Record<string, unknown>)
            : {}),
          ...(typeof input.factsOverride.clinical === 'object' &&
          input.factsOverride.clinical
            ? (input.factsOverride.clinical as Record<string, unknown>)
            : {}),
        },
      };
    }

    const payerKey = ctx.payerName ?? ctx.payerCode ?? '';
    const policy = await this.policyLookup.lookup(payerKey, ctx.procedureCode);
    const policyCond = this.policyLookup.evaluatePolicyCondition(
      policy.condition,
      ctx.facts,
    );

    const mn = await this.medicalNecessity.evaluate({
      tenantId: ctx.tenantId,
      payer: payerKey || null,
      procedureCode: ctx.procedureCode,
      encounterClass: ctx.encounterClass,
      facilityId: ctx.facilityId,
      facts: ctx.facts,
    });

    const citations: RuleCitation[] = [];
    for (const layer of mn.layers) {
      for (const m of layer.matches) {
        citations.push(
          toRuleCitation({
            ruleId: m.ruleId,
            source: m.source,
            code: m.code,
            outcome: m.outcome,
            text: m.handling,
          }),
        );
      }
    }

    if (!this.prisma?.enabled) {
      const merge = mergeAssessment({
        policy,
        layerSummaries: mn.layers.map((l) => ({
          layer: l.layer,
          outcome: l.outcome,
          ruleCount: l.matches.length,
          needsEscalation: l.needsEscalation,
        })),
        missingDocCount: policy.requiredDocs.length,
        eligibilityAuthRequired: ctx.eligibilityAuthRequired,
        policyConditionFailed: policyCond.failed,
      });
      const score = computeApprovalLikelihood({
        policyFound: policy.found,
        overallOutcome: merge.overallOutcome,
        layerPassCount: mn.layers.filter((l) => l.outcome === RuleLayerOutcome.PASS)
          .length,
        layerTotal: mn.layers.length,
        missingDocCount: policy.requiredDocs.length,
        requiredDocCount: Math.max(1, policy.requiredDocs.length),
        needsEscalation: merge.needsEscalation,
        hasNarrative: false,
      });
      return {
        dryRun: true,
        serviceOrderId: ctx.serviceOrderId,
        // Surfaced so a shadow comparison can be attributed to the procedure
        // it was about; divergence proposals group by (payer × procedure).
        procedureCode: ctx.procedureCode,
        merge,
        score,
        calibration: await this.calibrated(ctx.tenantId, score.approvalLikelihood),
        layers: mn.layers,
        policy,
        recommendation: this.toRecommendation(merge.decisionCode, citations, score.approvalLikelihood),
      };
    }

    const existing = await this.prisma.db.authorizationRequest.findFirst({
      where: { serviceOrderId: ctx.serviceOrderId, tenantId: ctx.tenantId, deletedAt: null },
    });

    const isReassess = Boolean(existing);
    let authId: string;
    if (existing) {
      authId = existing.id;
    } else {
      const createdAuth = await this.prisma.db.authorizationRequest.create({
        data: {
          tenantId: ctx.tenantId,
          serviceOrderId: ctx.serviceOrderId,
          requirement: policy.requirement,
          necessityNarrative: '',
          createdBy: actor,
          updatedBy: actor,
        },
      });
      authId = createdAuth.id;
    }

    const docSpecs = this.documentGap.buildSpecsFromPolicyAndRules(
      policy.requiredDocs,
      mn.layers.flatMap((l) =>
        l.matches.map((m) => ({
          handling: m.handling,
          citation: toRuleCitation({
            ruleId: m.ruleId,
            source: m.source,
            code: m.code,
            outcome: m.outcome,
            text: m.handling,
          }),
        })),
      ),
    );
    const docs = await this.documentGap.syncRequirements(
      ctx.tenantId,
      authId,
      docSpecs,
      actor,
      existing?.id,
    );

    const merge = mergeAssessment({
      policy,
      layerSummaries: mn.layers.map((l) => ({
        layer: l.layer,
        outcome: l.outcome,
        ruleCount: l.matches.length,
        needsEscalation: l.needsEscalation,
      })),
      missingDocCount: docs.missing,
      eligibilityAuthRequired: ctx.eligibilityAuthRequired,
      policyConditionFailed: policyCond.failed,
    });

    const score = computeApprovalLikelihood({
      policyFound: policy.found,
      overallOutcome: merge.overallOutcome,
      layerPassCount: mn.layers.filter((l) => l.outcome === RuleLayerOutcome.PASS)
        .length,
      layerTotal: mn.layers.length,
      missingDocCount: docs.missing,
      requiredDocCount: Math.max(1, docs.total),
      needsEscalation: merge.needsEscalation,
      hasNarrative: Boolean(existing?.necessityNarrative?.trim()),
    });

    const topFactors = [
      ...score.topFactors,
      ...(merge.discrepancyLogged
        ? [
            {
              key: 'eligibility_policy_discrepancy',
              weight: 0,
              earned: 0,
              detail: 'Eligibility authRequired=false but policy Required — policy wins',
            },
          ]
        : []),
    ];

    const eventType = isReassess
      ? 'preauth.reassessed'
      : merge.reviewStatus === 'Pending'
        ? 'preauth.pending_review'
        : 'preauth.assessed';
    const event = makeDomainEvent(
      eventType,
      ctx.tenantId,
      {
        authorizationRequestId: authId,
        serviceOrderId: ctx.serviceOrderId,
        visitId: ctx.visitId,
        requirement: merge.requirement,
        reviewStatus: merge.reviewStatus,
        missingDocumentCount: docs.missing,
      },
    );

    const updated = await this.prisma.withTenantTx(async (tx) => {
      const up = await tx.authorizationRequest.update({
        where: { id: authId },
        data: {
          requirement: merge.requirement,
          reviewStatus: merge.reviewStatus,
          submissionStatus: merge.submissionStatus,
          approvalLikelihood: score.approvalLikelihood,
          readinessScore: score.approvalLikelihood,
          decisionCode: merge.decisionCode,
          /*
            A re-assessment changes the score, the decision code, the document
            set and the top factors — the entire representation a reviewer would
            have been looking at. So it must move the validator too. Without this,
            a reviewer holding v1 would still satisfy `If-Match: 1` after the case
            had been completely re-assessed underneath them, which is the exact
            situation the precondition exists to catch.
          */
          version: { increment: 1 },
          eTag: randomUUID(),
          topFactors: topFactors as object[],
          missingDocuments: docs.rows.filter((r) => r.state !== 'Provided') as object[],
          updatedBy: actor,
        } as any,
        include: {
          documentRequirements: { where: { deletedAt: null } },
          ruleLayerResults: { where: { deletedAt: null } },
          serviceOrder: true,
        },
      });

      await (tx as any).outboxEvent.create({
        data: {
          tenantId: ctx.tenantId,
          topic: event.name,
          payload: event as any,
          published: false,
        },
      });

      return up;
    });

    await this.citations.persistLayers(ctx.tenantId, authId, mn.layers, actor);
    await this.releaseGate.syncOrderFromAuth({
      tenantId: ctx.tenantId,
      serviceOrderId: ctx.serviceOrderId,
      requirement: merge.requirement,
      actor,
    });

    await this.history?.append({
      tenantId: ctx.tenantId,
      authorizationRequestId: authId,
      serviceOrderId: ctx.serviceOrderId,
      eventType,
      version: updated.version,
      actor,
      payload: {
        requirement: merge.requirement,
        reviewStatus: merge.reviewStatus,
        submissionStatus: merge.submissionStatus,
        decisionCode: merge.decisionCode,
        approvalLikelihood: score.approvalLikelihood,
        missingDocumentCount: docs.missing,
      },
    });

    const recommendation = this.toRecommendation(
      merge.decisionCode,
      citations,
      score.approvalLikelihood,
    );

    this.metrics?.record({
      name: 'preauth_assess_total',
      tenantId: ctx.tenantId,
      dimensions: {
        requirement: merge.requirement,
        recommendation: mapPreauthRecommendation(merge.decisionCode, recommendation),
        dryRun: false,
      },
    });
    this.metrics?.record({
      name: 'preauth_assess_recommendation',
      tenantId: ctx.tenantId,
      dimensions: {
        recommendation: mapPreauthRecommendation(merge.decisionCode, recommendation),
      },
    });

    return {
      dryRun: false,
      authorizationRequest: updated,
      layers: mn.layers,
      policy,
      merge,
      score: { ...score, topFactors },
      /*
        Reported next to the raw score, never in place of it. The raw feature sum
        is what `topFactors` explains and what the release gate's own rule-based
        conditions were written against; the calibrated figure is the one an
        operator should read as a probability. Both are returned so neither has to
        be inferred from the other.
      */
      calibration: await this.calibrated(ctx.tenantId, score.approvalLikelihood),
      documents: docs,
      recommendation,
      event,
      caseId: ctx.caseId,
      // See the dry-run branch: attribution for divergence grouping.
      procedureCode: ctx.procedureCode,
      clinicalFactsKeys: Object.keys(ctx.facts),
    };
  }

  /**
   * Calibrate a raw score, degrading to the raw score itself.
   *
   * Wrapped rather than called inline because there are two return paths and this
   * must behave identically on both — a dry run and a persisted assessment
   * reporting differently calibrated numbers for the same inputs would be a defect
   * nobody would find until an operator compared them.
   */
  private async calibrated(tenantId: string, rawScore: number) {
    if (!this.calibration) {
      return {
        probability: rawScore,
        calibrated: false,
        reason: 'Calibration service not wired; raw feature score reported',
        rawScore,
      };
    }
    return this.calibration.calibrate(tenantId, rawScore);
  }

  private toRecommendation(
    decisionCode: string,
    citations: RuleCitation[],
    confidencePct: number,
  ): AgentRecommendation {
    const action =
      decisionCode === 'NOT_REQUIRED'
        ? 'PROCEED'
        : decisionCode === 'BLOCKED_MISSING_INFORMATION'
          ? 'REQUEST_INFO'
          : decisionCode === 'ESCALATION_REQUIRED' ||
              decisionCode === 'CONFLICTING_INFORMATION' ||
              decisionCode === 'RULE_NOT_AVAILABLE'
            ? 'ESCALATE'
            : decisionCode === 'BLOCKED_RULE_VIOLATION'
              ? 'HOLD'
              : 'APPROVE';

    return {
      agentId: 'preauth',
      action,
      confidence: confidencePct / 100,
      rationale: `Deterministic assessment: ${decisionCode}`,
      citations,
    };
  }
}
