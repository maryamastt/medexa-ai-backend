import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CaseSubmissionStatus } from '@prisma/client';
import { DecisionOutcome } from '../../../common/enums';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { RuleEvaluationResult } from '../../../infrastructure/rules-engine/rules.evaluator';
import {
  MedicalNecessityService,
  type MedicalNecessityResult,
} from '../../preauth/services/medical-necessity.service';
import { RuleLayerOutcome } from '../../rules/constants/rule-enums';
import { EligibilityAgent } from '../../eligibility/services/eligibility-agent';
import { isDemoRunEnabled, parseDemoRunState } from '../demo-run.constants';
import { findDemoProfileByKey } from '../profiles/demo-patient-profiles';
import { upsertAgentDecision } from './agent-decision-recorder';

type AgentRunResult = {
  agentKey: string;
  evaluation: RuleEvaluationResult;
  deterministic: true;
};

@Injectable()
export class DemoAgentOrchestratorService {
  private readonly logger = new Logger(DemoAgentOrchestratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibilityAgent: EligibilityAgent,
    private readonly medicalNecessity: MedicalNecessityService,
  ) {}

  async onCaseBootstrapped(input: {
    tenantId: string;
    caseId: string;
    visitId: string;
    eligibilityCheckId: string;
  }): Promise<void> {
    if (!isDemoRunEnabled()) return;
    await this.recordEligibilityDecision(input);
    await this.evaluatePreauth(input.caseId, input.tenantId);
  }

  async recordEligibilityDecision(input: {
    tenantId: string;
    caseId: string;
    visitId: string;
    eligibilityCheckId: string;
  }): Promise<void> {
    if (!isDemoRunEnabled()) return;

    const check = await this.prisma.eligibilityCheck.findFirst({
      where: { id: input.eligibilityCheckId, tenantId: input.tenantId },
      include: {
        visit: { include: { coverage: { include: { payer: true } } } },
      },
    });
    if (!check?.visit) return;

    const payerCode = check.visit.coverage?.payer?.payerCode ?? check.visit.coverage?.payer?.name;
    const result = (await this.eligibilityAgent.run({
      tenantId: input.tenantId,
      payer: payerCode,
      serviceDate: check.visit.registeredOn.toISOString().slice(0, 10),
      registeredOn: check.visit.registeredOn.toISOString().slice(0, 10),
      outcome: check.outcome,
      authRequired: check.authRequired,
      department: check.department,
      eligibilityCheckId: check.id,
    })) as AgentRunResult;

    const evaluation = result.evaluation;
    await upsertAgentDecision(this.prisma, {
      seed: `demo-eligibility:${input.caseId}:${check.id}`,
      tenantId: input.tenantId,
      caseId: input.caseId,
      visitId: input.visitId,
      agent: 'eligibility',
      decision: check.outcome,
      explanation: evaluation.reasons[0] ?? check.explanation ?? 'Eligibility rules evaluated.',
      ruleCited: (evaluation.matchedRuleIds ?? []).join(',') || null,
      readinessScore: check.readinessScore,
      inputsRef: {
        eligibilityCheckId: check.id,
        rulesOutcome: evaluation.outcome,
        layerOutcome: evaluation.layerOutcome,
      },
    });
  }

  async evaluatePreauth(caseId: string, tenantId: string): Promise<Record<string, unknown>> {
    if (!isDemoRunEnabled()) return { skipped: true };

    const kase = await this.loadDemoCase(caseId, tenantId);
    const profile = findDemoProfileByKey(parseDemoRunState(kase.overrideReason)?.profileKey ?? '');
    const facts = profile?.clinicalFacts;
    const serviceLine = kase.serviceLines[0];
    const serviceOrder = kase.serviceOrders[0];
    const authRequest = Array.isArray(serviceOrder?.authorizationRequest)
      ? serviceOrder.authorizationRequest[0] ?? null
      : serviceOrder?.authorizationRequest ?? null;
    const missingDocs = authRequest?.documentRequirements?.filter((d: { state: string }) => d.state !== 'SATISFIED').length ?? 0;

    const serviceDate = kase.visit?.registeredOn.toISOString().slice(0, 10) ?? new Date().toISOString().slice(0, 10);
    const mnResult = await this.medicalNecessity.evaluate({
      tenantId,
      payer: kase.payer.payerCode,
      procedureCode: facts?.cptCode ?? serviceLine?.code ?? '',
      encounterClass: null,
      facilityId: null,
      facts: {
        authRequired: facts?.authRequired ?? serviceLine?.authRequired ?? false,
        docReady: serviceLine?.docReady ?? facts?.docReady ?? true,
        missingDocuments: missingDocs > 0,
        missingDocumentCount: missingDocs,
        priorAuthNumber: facts?.priorAuthNumber ?? null,
        billedUnits: facts?.billedUnits ?? serviceLine?.quantity ?? 1,
        authorizedUnits: facts?.authorizedUnits ?? null,
        cptCode: facts?.cptCode ?? serviceLine?.code ?? '',
      },
    });

    const evaluation = toRuleEvaluationResult(mnResult);

    const decision = preauthDecisionLabel(evaluation, facts?.authRequired === true);
    const explanation = evaluation.reasons[0] ?? 'Pre-Authorization rules evaluated.';

    await upsertAgentDecision(this.prisma, {
      seed: `demo-preauth:${caseId}`,
      tenantId,
      caseId,
      visitId: kase.visitId,
      agent: 'preauth',
      decision,
      explanation,
      ruleCited: (evaluation.matchedRuleIds ?? []).join(',') || null,
      readinessScore: readinessFromOutcome(evaluation.outcome),
      inputsRef: {
        rulesOutcome: evaluation.outcome,
        layerOutcome: evaluation.layerOutcome,
        missingDocuments: missingDocs,
      },
    });

    await this.applyPreauthEvaluation(kase.id, authRequest?.id ?? null, evaluation, decision);

    this.logger.log(`Preauth agent evaluated case ${caseId} → ${decision}`);
    return { caseId, decision, explanation, rulesOutcome: evaluation.outcome };
  }

  async recordSubmissionStage(
    caseId: string,
    tenantId: string | undefined,
    stage: 'scrub' | 'submit' | 'ack',
    detail: { passed?: boolean; blockers?: number; submissionId?: string | null },
  ): Promise<void> {
    if (!isDemoRunEnabled() || !tenantId) return;

    const kase = await this.prisma.case.findFirst({ where: { id: caseId, tenantId } });
    if (!kase || !parseDemoRunState(kase.overrideReason)?.profileKey) return;

    const decision =
      stage === 'scrub'
        ? detail.passed ? 'ScrubPassed' : 'ScrubBlocked'
        : stage === 'submit'
          ? 'Submitted'
          : 'Acknowledged';
    const explanation =
      stage === 'scrub'
        ? detail.passed
          ? 'BRVR scrub passed; claim ready for transmission.'
          : `BRVR scrub blocked with ${detail.blockers ?? 0} blocker(s).`
        : stage === 'submit'
          ? 'Claim transmitted via submission pipeline.'
          : 'Payer ACK captured; remittance may follow.';

    await upsertAgentDecision(this.prisma, {
      seed: `demo-submission:${caseId}:${stage}`,
      tenantId,
      caseId,
      visitId: kase.visitId,
      agent: 'submission',
      decision,
      explanation,
      readinessScore: stage === 'scrub' && !detail.passed ? 40 : 90,
      inputsRef: {
        stage,
        submissionId: detail.submissionId ?? null,
        blockers: detail.blockers ?? 0,
      },
    });

    if (stage !== 'scrub' || detail.passed) {
      await this.prisma.case.update({
        where: { id: caseId },
        data: {
          agentDecision: decision,
          agentExplanation: explanation,
          readinessScore: stage === 'scrub' && !detail.passed ? 40 : Math.max(kase.readinessScore, 75),
        },
      });
    }
  }

  private async applyPreauthEvaluation(
    caseId: string,
    authRequestId: string | null,
    evaluation: RuleEvaluationResult,
    decision: string,
  ): Promise<void> {
    const explanation = evaluation.reasons[0] ?? 'Pre-Authorization rules evaluated.';
    const readinessScore = readinessFromOutcome(evaluation.outcome);

    if (authRequestId) {
      const payerDecision =
        evaluation.outcome === DecisionOutcome.APPROVED
          ? decision === 'NOT_REQUIRED'
            ? 'NOT_REQUIRED'
            : 'APPROVED'
          : evaluation.outcome === DecisionOutcome.DENIED
            ? 'DENIED'
            : 'PENDING';
      const reviewStatus =
        evaluation.outcome === DecisionOutcome.REVIEW ? 'PENDING' : 'COMPLETED';
      const submissionStatus =
        evaluation.outcome === DecisionOutcome.APPROVED ? 'READY' : 'NOT_READY';

      await this.prisma.authorizationRequest.update({
        where: { id: authRequestId },
        data: {
          payerDecision,
          reviewStatus,
          submissionStatus,
          updatedBy: 'preauth_agent',
        },
      });
    }

    await this.prisma.case.update({
      where: { id: caseId },
      data: {
        agentDecision: decision,
        agentExplanation: explanation,
        readinessScore,
        ...(evaluation.outcome === DecisionOutcome.APPROVED
          ? { workflowStep: 'Claim Submission', submissionStatus: CaseSubmissionStatus.NotReady }
          : evaluation.outcome === DecisionOutcome.DENIED
            ? { workflowStep: 'Pre-Authorization' }
            : {}),
      },
    });
  }

  private async loadDemoCase(caseId: string, tenantId: string) {
    const kase = await this.prisma.case.findFirst({
      where: { id: caseId, tenantId, deletedAt: null },
      include: {
        payer: true,
        visit: true,
        serviceLines: true,
      },
    });
    if (!kase || !parseDemoRunState(kase.overrideReason)?.profileKey) {
      throw new NotFoundException(`Demo case ${caseId} not found`);
    }
    const serviceOrders = kase.visitId
      ? await this.prisma.serviceOrder.findMany({
          where: { tenantId, visitId: kase.visitId },
          include: { authorizationRequest: { include: { documentRequirements: true } } },
        })
      : [];
    return { ...kase, serviceOrders };
  }
}

function preauthDecisionLabel(evaluation: RuleEvaluationResult, authRequired: boolean): string {
  if (!authRequired && evaluation.outcome === DecisionOutcome.APPROVED) return 'NOT_REQUIRED';
  if (evaluation.outcome === DecisionOutcome.APPROVED) return 'APPROVED';
  if (evaluation.outcome === DecisionOutcome.DENIED) return 'DENIED';
  if (evaluation.outcome === DecisionOutcome.REVIEW) return 'REVIEW';
  return String(evaluation.outcome);
}

function readinessFromOutcome(outcome: DecisionOutcome): number {
  if (outcome === DecisionOutcome.APPROVED) return 90;
  if (outcome === DecisionOutcome.REVIEW) return 55;
  if (outcome === DecisionOutcome.DENIED) return 25;
  return 40;
}

function toRuleEvaluationResult(result: MedicalNecessityResult): RuleEvaluationResult {
  const matchedRuleIds = result.layers.flatMap((layer) =>
    layer.matches.map((match) => match.ruleId).filter(Boolean),
  );
  const reasons = result.layers.flatMap((layer) =>
    layer.decisions.map((decision) => `${decision.code}: ${decision.text}`),
  );
  return {
    outcome: decisionOutcomeFromMedicalNecessity(result),
    layerOutcome: result.overallOutcome,
    asOf: new Date().toISOString().slice(0, 10),
    matchedRuleIds,
    reasons,
    evaluation: {
      outcome: result.overallOutcome,
      layers: [],
      asOf: new Date().toISOString().slice(0, 10),
    },
    deterministic: true,
  };
}

function decisionOutcomeFromMedicalNecessity(result: MedicalNecessityResult): DecisionOutcome {
  if (result.needsEscalation || result.overallOutcome === RuleLayerOutcome.WARNING) {
    return DecisionOutcome.REVIEW;
  }
  if (result.overallOutcome === RuleLayerOutcome.FAIL) return DecisionOutcome.DENIED;
  if (result.overallOutcome === RuleLayerOutcome.PASS) return DecisionOutcome.APPROVED;
  return DecisionOutcome.UNKNOWN;
}
