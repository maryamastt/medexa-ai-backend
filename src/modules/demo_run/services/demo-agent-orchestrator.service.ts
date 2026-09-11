import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CaseSubmissionStatus } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { AgentRecommendation, RecommendationAction } from '../../../common/contracts/api-objects';
import { EligibilityAgent } from '../../eligibility/services/eligibility-agent';
import { mapPreauthRecommendation } from '../../preauth/mappers/preauth-api.mapper';
import type { PreauthDecisionCode } from '../../preauth/constants/preauth-enums';
import { PreauthAgent } from '../../preauth/services/preauth-agent';
import { isDemoRunEnabled, DEMO_AGENT_SCOPES, parseDemoRunState } from '../demo-run.constants';
import { upsertAgentDecision } from './agent-decision-recorder';

type AgentRunResult = {
  agentKey: string;
  evaluation: {
    matchedRuleIds?: string[];
    reasons?: string[];
    outcome?: string;
    layerOutcome?: string;
  };
  deterministic: true;
};

type PreauthAgentRun = {
  status?: string;
  decisionCode?: string;
  recommendation?: string;
  explanation?: string;
  agentRunId?: string | null;
  error?: string;
};

@Injectable()
export class DemoAgentOrchestratorService {
  private readonly logger = new Logger(DemoAgentOrchestratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibilityAgent: EligibilityAgent,
    private readonly preauthAgent: PreauthAgent,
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
      explanation: evaluation.reasons?.[0] ?? check.explanation ?? 'Eligibility rules evaluated.',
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
    const serviceOrder = kase.serviceOrders[0];
    if (!serviceOrder) {
      throw new NotFoundException(`No service order for demo case ${caseId}`);
    }

    let agentOutput: PreauthAgentRun = { status: 'FAILED' };
    try {
      await this.prisma.runWithTenant({ tenantId }, async () => {
        agentOutput = (await this.preauthAgent.run({
          tenantId,
          serviceOrderId: serviceOrder.id,
          payer: kase.payer.payerCode,
          actor: 'demo-run-orchestrator',
          principalScopes: [...DEMO_AGENT_SCOPES],
          draftNarrative: false,
          buildPacket: false,
        })) as PreauthAgentRun;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`PreauthAgent failed for case ${caseId}: ${msg}`);
      agentOutput = { status: 'FAILED', error: msg };
    }

    const decisionCode = String(agentOutput.decisionCode ?? 'RULE_NOT_AVAILABLE');
    const recommendationAction = (agentOutput.recommendation ?? 'ESCALATE') as RecommendationAction;
    const recommendationWire = mapPreauthRecommendation(decisionCode, {
      agentId: 'preauth',
      action: recommendationAction,
      confidence: 0,
      rationale: '',
      citations: [],
    } satisfies AgentRecommendation);
    const caseDecision = demoCaseDecisionFromCode(decisionCode);
    const explanation =
      agentOutput.error ??
      `Preauth assessment: ${decisionCode} (${recommendationWire}).`;

    const authRequest = serviceOrder.authorizationRequest;
    await upsertAgentDecision(this.prisma, {
      seed: `demo-preauth:${caseId}`,
      tenantId,
      caseId,
      visitId: kase.visitId,
      agent: 'preauth',
      decision: caseDecision,
      explanation,
      ruleCited: null,
      readinessScore: readinessFromDecisionCode(decisionCode),
      inputsRef: {
        decisionCode,
        recommendation: recommendationWire,
        recommendationAction: agentOutput.recommendation ?? null,
        agentRunId: agentOutput.agentRunId ?? null,
        agentStatus: agentOutput.status ?? null,
        serviceOrderId: serviceOrder.id,
        missingDocuments:
          authRequest?.documentRequirements?.filter((d) => d.state !== 'Provided').length ?? 0,
      },
    });

    await this.applyPreauthToCase(caseId, decisionCode, explanation);

    this.logger.log(`Preauth agent evaluated case ${caseId} → ${decisionCode} (${caseDecision})`);
    return {
      caseId,
      decision: caseDecision,
      decisionCode,
      recommendation: recommendationWire,
      explanation,
      agentStatus: agentOutput.status ?? null,
    };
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

  private async applyPreauthToCase(
    caseId: string,
    decisionCode: string,
    explanation: string,
  ): Promise<void> {
    const readinessScore = readinessFromDecisionCode(decisionCode);
    const clearsForClaims =
      decisionCode === 'NOT_REQUIRED' || decisionCode === 'READY_FOR_HUMAN_REVIEW';

    await this.prisma.case.update({
      where: { id: caseId },
      data: {
        agentDecision: demoCaseDecisionFromCode(decisionCode),
        agentExplanation: explanation,
        readinessScore,
        ...(clearsForClaims
          ? { workflowStep: 'Claim Submission', submissionStatus: CaseSubmissionStatus.NotReady }
          : decisionCode === 'BLOCKED_RULE_VIOLATION'
            ? { workflowStep: 'Pre-Authorization' }
            : { workflowStep: 'Pre-Authorization' }),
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
          orderBy: { createdAt: 'asc' },
        })
      : [];
    return { ...kase, serviceOrders };
  }
}

/** Map PreauthDecisionCode → demo case agentDecision label (work-queue vocabulary). */
export function demoCaseDecisionFromCode(decisionCode: string): string {
  switch (decisionCode as PreauthDecisionCode) {
    case 'NOT_REQUIRED':
      return 'NOT_REQUIRED';
    case 'READY_FOR_HUMAN_REVIEW':
      return 'APPROVED';
    case 'BLOCKED_MISSING_INFORMATION':
      return 'REVIEW';
    case 'BLOCKED_RULE_VIOLATION':
      return 'DENIED';
    case 'ESCALATION_REQUIRED':
    case 'CONFLICTING_INFORMATION':
    case 'RULE_NOT_AVAILABLE':
      return 'REVIEW';
    default:
      return decisionCode;
  }
}

export function readinessFromDecisionCode(decisionCode: string): number {
  switch (decisionCode) {
    case 'NOT_REQUIRED':
    case 'READY_FOR_HUMAN_REVIEW':
      return 90;
    case 'BLOCKED_MISSING_INFORMATION':
      return 55;
    case 'BLOCKED_RULE_VIOLATION':
      return 25;
    default:
      return 40;
  }
}
