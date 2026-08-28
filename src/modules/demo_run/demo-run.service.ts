import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { isDemoRunEnabled, parseDemoRunState } from './demo-run.constants';
import { DEMO_PATIENT_PROFILES, findDemoProfileByKey } from './profiles/demo-patient-profiles';
import { DemoDenialOrchestratorService } from './services/demo-denial-orchestrator.service';
import { DemoAppealLoopService } from './services/demo-appeal-loop.service';
import { DemoCaseBootstrapService } from './services/demo-case-bootstrap.service';
import { DemoEraOrchestratorService } from './services/demo-era-orchestrator.service';
import type { SimulateEraDto } from './dto/simulate-era.dto';

@Injectable()
export class DemoRunService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bootstrap: DemoCaseBootstrapService,
    private readonly eraOrchestrator: DemoEraOrchestratorService,
    private readonly appealLoop: DemoAppealLoopService,
    private readonly denialOrchestrator: DemoDenialOrchestratorService,
  ) {}

  enabled(): boolean {
    return isDemoRunEnabled();
  }

  listProfiles() {
    return DEMO_PATIENT_PROFILES.map((p) => ({
      key: p.key,
      patientName: p.patientName,
      emiratesId: p.emiratesId,
      mrn: p.mrn,
      payerMockKey: p.payerMockKey,
      clinicalFacts: p.clinicalFacts,
      remittanceKnobSetCount: p.remittanceKnobSets.length,
    }));
  }

  async workQueue(tenantId: string) {
    const rows = await this.prisma.case.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: [{ nearBreach: 'desc' }, { slaMinutesRemaining: 'asc' }],
      include: {
        patient: true,
        visit: true,
        agentDecisions: { orderBy: { createdAt: 'desc' }, take: 5 },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      caseRef: row.caseRef,
      workflowStep: row.workflowStep,
      riskLevel: row.riskLevel,
      readinessScore: row.readinessScore,
      agentDecision: row.agentDecision,
      agentExplanation: row.agentExplanation,
      slaMinutesRemaining: row.slaMinutesRemaining,
      nearBreach: row.nearBreach,
      submissionStatus: row.submissionStatus,
      paymentStatus: row.paymentStatus,
      visitId: row.visitId,
      patientId: row.patientId,
      demoRun: parseDemoRunState(row.overrideReason),
      recentAgentDecisions: row.agentDecisions.map((d) => ({
        agent: d.agent,
        decision: d.decision,
        explanation: d.explanation,
        createdAt: d.createdAt.toISOString(),
      })),
    }));
  }

  async agentTimeline(caseId: string, tenantId: string) {
    const decisions = await this.prisma.agentDecision.findMany({
      where: { caseId, tenantId },
      orderBy: { createdAt: 'asc' },
    });
    return decisions.map((d) => ({
      id: d.id,
      agent: d.agent,
      decision: d.decision,
      explanation: d.explanation,
      ruleCited: d.ruleCited,
      readinessScore: d.readinessScore,
      createdAt: d.createdAt.toISOString(),
      inputsRef: d.inputsRef,
    }));
  }

  onEligibilityCompleted(params: Parameters<DemoCaseBootstrapService['onEligibilityCompleted']>[0]) {
    return this.bootstrap.onEligibilityCompleted(params);
  }

  onClaimAcknowledged(caseId: string, tenantId?: string) {
    return this.eraOrchestrator.onClaimAcknowledged(caseId, tenantId);
  }

  prepareClaimResubmit(caseId: string, tenantId: string) {
    return this.appealLoop.prepareClaimResubmit(caseId, tenantId);
  }

  denialContext(caseId: string, tenantId: string) {
    return this.denialOrchestrator.denialContextForCase(caseId, tenantId);
  }

  createDenialFromVariance(varianceId: string, tenantId: string) {
    return this.denialOrchestrator.createFromVariance(varianceId, tenantId);
  }

  runAppealPipeline(denialCaseId: string, tenantId: string) {
    return this.denialOrchestrator.runAppealPipeline(denialCaseId, tenantId);
  }

  submitAppealMock(denialCaseId: string, tenantId: string) {
    return this.denialOrchestrator.submitAppealMock(denialCaseId, tenantId);
  }

  satisfyClinicalDocs(caseId: string, tenantId: string) {
    return this.appealLoop.satisfyClinicalDocs(caseId, tenantId);
  }

  async simulateEra(caseId: string, tenantId: string, dto: SimulateEraDto) {
    const kase = await this.prisma.case.findFirst({ where: { id: caseId, tenantId } });
    if (!kase) throw new NotFoundException(`Case ${caseId} not found`);

    const state = parseDemoRunState(kase.overrideReason);
    const profile = state ? findDemoProfileByKey(state.profileKey) : undefined;
    const defaultKnobs = profile?.remittanceKnobSets[state?.eraIteration ?? 0] ?? { payRatio: 1 };

    return this.eraOrchestrator.simulateEra(
      caseId,
      tenantId,
      {
        payRatio: dto.payRatio ?? defaultKnobs.payRatio,
        denialCode: dto.denialCode ?? defaultKnobs.denialCode,
        adjustmentReason: dto.adjustmentReason ?? defaultKnobs.adjustmentReason,
      },
      dto.advanceIteration === true,
    );
  }
}
