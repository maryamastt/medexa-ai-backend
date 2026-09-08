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
import { StageTrace } from '../domain/stage-trace';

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

    /*
      The run's own account of itself. Every payload passes through the trace's
      redaction on the way in, so instrumenting a stage cannot be the thing that
      carries an identifier past the boundary — see `domain/stage-trace.ts`.
    */
    const trace = new StageTrace();

    const ctx = await this.clinicalFacts.loadOrderContext(
      input.tenantId,
      input.serviceOrderId,
    );

    trace.record('01', 'Tenant Boundary', 'PASS', {
      tenantBound: true,
      // The id itself, not the patient behind it — this is the scoping key the
      // RLS session is set from, and it is what stage 01 actually asserts.
      tenantId: ctx.tenantId,
      serviceOrderId: ctx.serviceOrderId,
      visitId: ctx.visitId,
    });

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

    // Stage 02 records the *shape* of what reached the reasoning layer: which
    // clinical facts were present, never their identifying content. Counting
    // the keys is the assertion — "these facts, no identifiers" — and the
    // trace's redaction enforces the second half of that claim.
    trace.record('02', 'De-identification', 'PASS', {
      procedureCode: ctx.procedureCode,
      encounterClass: ctx.encounterClass,
      diagnosisCodes: ctx.diagnosisCodes ?? [],
      clinicalFactKeys: Object.keys(ctx.facts ?? {}).sort(),
      factsOverridden: Boolean(
        input.factsOverride && Object.keys(input.factsOverride).length > 0,
      ),
    });

    const payerKey = ctx.payerName ?? ctx.payerCode ?? '';
    const policy = await this.policyLookup.lookup(payerKey, ctx.procedureCode);
    const policyCond = this.policyLookup.evaluatePolicyCondition(
      policy.condition,
      ctx.facts,
    );

    trace.record(
      '03',
      'Authorization Lookup',
      policy.found ? 'PASS' : 'BLOCKED',
      {
        payerKey: payerKey || '(none — falls to the cross-payer default)',
        serviceCode: ctx.procedureCode,
        requirement: policy.requirement,
        policyRef: policy.policyRef ?? null,
        requiredDocs: policy.requiredDocs,
        found: policy.found,
        // The gate expression and how it evaluated, which is the only honest
        // way to show why a Conditional row held or released.
        condition: policy.condition ?? null,
        conditionEvaluated: policy.condition
          ? { ok: policyCond.ok, failed: policyCond.failed, skipped: policyCond.skipped }
          : null,
      },
      policy.found
        ? undefined
        : 'No policy row on file for this payer and service — routed to a human rather than assumed either way.',
    );

    const mn = await this.medicalNecessity.evaluate({
      tenantId: ctx.tenantId,
      payer: payerKey || null,
      procedureCode: ctx.procedureCode,
      encounterClass: ctx.encounterClass,
      facilityId: ctx.facilityId,
      facts: ctx.facts,
    });

    trace.record('04', 'Precedence Lattice', 'PASS', {
      layers: mn.layers.map((l) => ({
        layer: l.layer,
        outcome: l.outcome,
        ruleCount: l.matches.length,
        needsEscalation: l.needsEscalation,
        // Which rules fired, by id — the citation trail a determination has to
        // be defensible against. L2 dominating L1 is visible here or nowhere.
        rules: l.matches.slice(0, 12).map((m) => ({
          ruleId: m.ruleId,
          code: m.code,
          source: m.source,
          outcome: m.outcome,
        })),
      })),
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
      const dryCalibration = await this.calibrated(
        ctx.tenantId,
        score.approvalLikelihood,
      );
      trace.record('09', 'Calibration', 'PASS', {
        raw: score.approvalLikelihood,
        calibrated: dryCalibration,
      });
      // Everything past scoring needs somewhere to write. Naming each one is
      // the difference between a short run and an apparently broken one.
      for (const [stage, name] of [
        ['05', 'Document Gaps'],
        ['11', 'ClaimResponse Draft'],
        ['15', 'Concurrency + Outbox'],
        ['16', 'SLA Countdown'],
      ] as const) {
        trace.skip(stage, name, 'Dry run — no database, so nothing is persisted.');
      }

      return {
        dryRun: true,
        serviceOrderId: ctx.serviceOrderId,
        // Surfaced so a shadow comparison can be attributed to the procedure
        // it was about; divergence proposals group by (payer × procedure).
        procedureCode: ctx.procedureCode,
        merge,
        score,
        calibration: dryCalibration,
        layers: mn.layers,
        policy,
        recommendation: this.toRecommendation(merge.decisionCode, citations, score.approvalLikelihood),
        trace: trace.toJSON(),
      };
    }

    const existing = await this.prisma.db.authorizationRequest.findFirst({
      where: { serviceOrderId: ctx.serviceOrderId, tenantId: ctx.tenantId, deletedAt: null },
    });

    const isReassess = Boolean(existing);
    const authId = existing
      ? existing.id
      : (
          await this.prisma.db.authorizationRequest.create({
            data: {
              tenantId: ctx.tenantId,
              serviceOrderId: ctx.serviceOrderId,
              requirement: policy.requirement,
              necessityNarrative: '',
              createdBy: actor,
              updatedBy: actor,
            },
          })
        ).id;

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
      ctx.releaseState,
    );

    trace.record(
      '05',
      'Document Gaps',
      docs.missing > 0 ? 'BLOCKED' : 'PASS',
      {
        required: docSpecs.length,
        missing: docs.missing,
        requirements: docs.rows.slice(0, 20).map((r) => ({
          code: (r as { code?: string }).code ?? null,
          state: (r as { state?: string }).state ?? null,
        })),
      },
      docs.missing > 0
        ? `${docs.missing} required document(s) absent — the request stops here rather than at the payer, so no denial lands on the record.`
        : undefined,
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

    /*
      Stages 06–08 are the model's half of the pipeline, and `assess` does not
      run them — the narrative is drafted behind its own endpoint. Recording
      them as skipped, with that as the reason, is the point rather than an
      omission: it shows a reader exactly where the deterministic path ends and
      why a determination still exists without a model. The API specification
      says the same thing from the other direction, with `narrativeUnavailable`.
    */
    const hasNarrative = Boolean(existing?.necessityNarrative?.trim());
    if (!hasNarrative) {
      for (const [stage, name] of [
        ['06', 'Retrieval'],
        ['07', 'Narrative + Grounding Gate'],
        ['08', 'Critic'],
      ] as const) {
        trace.skip(
          stage,
          name,
          'Narrative not drafted in this run — assess is deterministic and defers the model to POST draft-narrative. The decision does not depend on it.',
        );
      }
    }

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

    /*
      One transaction, not two.

      `authId` above is either an existing row or one this method just created
      through `prisma.db` — the request's own tenant-scoped transaction. Opening
      a *second* transaction here to update it meant the update could not see a
      create that had not committed yet, and Prisma reported it as the thing it
      literally is: "No record was found for an update." The failure was
      reliable on a first assessment and invisible on every re-assessment, since
      by then the row was long committed — which is exactly the shape of bug
      that survives a test suite and fails the first time a person tries it.

      Using the ambient transaction also strengthens the outbox guarantee below
      rather than weakening it: the state change, the event, and the create that
      preceded them now commit or roll back as one unit.
    */
    const updated = await (async (tx: typeof this.prisma.db) => {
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
    })(this.prisma.db);

    trace.record('15', 'Concurrency + Outbox', 'PASS', {
      authorizationRequestId: authId,
      version: updated.version,
      eTag: (updated as { eTag?: string }).eTag ?? null,
      outboxEvent: event.name,
      // Stated because it is the invariant, not an implementation detail: the
      // state change and its event commit together or not at all.
      atomicWithStateChange: true,
    });

    trace.record(
      '16',
      'SLA Countdown',
      (updated as { expiresAt?: Date | null }).expiresAt ? 'PASS' : 'SKIPPED',
      {
        expiresAt:
          (updated as { expiresAt?: Date | null }).expiresAt?.toISOString?.() ?? null,
      },
      (updated as { expiresAt?: Date | null }).expiresAt
        ? undefined
        : 'No expiry set on this request, so no regulatory clock is running against it.',
    );

    await this.citations.persistLayers(ctx.tenantId, authId, mn.layers, actor);
    await this.releaseGate.syncOrderFromAuth({
      tenantId: ctx.tenantId,
      serviceOrderId: ctx.serviceOrderId,
      requirement: merge.requirement,
      actor,
    });

    trace.record(
      '10',
      'Release Gate',
      merge.requirement === 'NotRequired' ? 'PASS' : 'BLOCKED',
      {
        requirement: merge.requirement,
        reviewStatus: merge.reviewStatus,
        submissionStatus: merge.submissionStatus,
        decisionCode: merge.decisionCode,
        needsEscalation: merge.needsEscalation,
      },
      merge.requirement === 'NotRequired'
        ? undefined
        : `Held: only NotRequired releases a service, and this resolved to ${merge.requirement}.`,
    );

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

    /*
      Hoisted out of the return so stage 09 reports the same object the caller
      receives. Computing it twice would let the trace and the response disagree
      about a number an operator reads as a probability.
    */
    const calibration = await this.calibrated(
      ctx.tenantId,
      score.approvalLikelihood,
    );

    trace.record('09', 'Calibration', 'PASS', {
      raw: score.approvalLikelihood,
      calibrated: (calibration as { probability?: number }).probability ?? null,
      wasCalibrated: (calibration as { calibrated?: boolean }).calibrated ?? false,
      reason: (calibration as { reason?: string }).reason ?? null,
      // Both surfaced, never one substituted for the other — a calibrated 0.61
      // read as a raw 0.85 is the mistake this stage exists to prevent.
      topFactors: topFactors.map((f) => ({
        key: f.key,
        weight: f.weight,
        earned: f.earned,
      })),
    });

    trace.record('11', 'ClaimResponse Draft', 'PASS', {
      status: 'draft',
      use: 'preauthorization',
      decisionCode: merge.decisionCode,
      requirement: merge.requirement,
      // The artifact exists; the authority does not. It stays a draft until a
      // human acts, which is invariant 3 of the SOW.
      actionable: false,
      reviewStatus: merge.reviewStatus,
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
      calibration: calibration,
      documents: docs,
      recommendation,
      event,
      caseId: ctx.caseId,
      // See the dry-run branch: attribution for divergence grouping.
      procedureCode: ctx.procedureCode,
      clinicalFactsKeys: Object.keys(ctx.facts),
      /*
        The run's account of itself, ordered by stage. Carried inside the
        existing `resultJson` on the operation, so this costs no migration.
        Every payload has already passed the trace's redaction — see
        `domain/stage-trace.ts` for why that guard sits on the write path
        rather than in a review checklist.
      */
      trace: trace.toJSON(),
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
