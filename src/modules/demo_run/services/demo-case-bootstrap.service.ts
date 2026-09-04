import { Injectable, Logger } from '@nestjs/common';
import { CaseStatus, CaseSubmissionStatus, DiagnosisType, Prisma } from '@prisma/client';
import { DocumentState } from '../../rules/constants/rule-enums';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DEMO_RUN_APP_USER_ID,
  DEMO_RUN_FACILITY_ID,
  isDemoRunEnabled,
  mergeDemoRunState,
} from '../demo-run.constants';
import {
  findDemoProfileByEmiratesId,
  type DemoPatientProfile,
} from '../profiles/demo-patient-profiles';
import { DemoAgentOrchestratorService } from './demo-agent-orchestrator.service';

const ELIGIBLE_OUTCOMES = new Set(['ELIGIBLE', 'Eligible', 'BYPASSED', 'Bypassed']);

@Injectable()
export class DemoCaseBootstrapService {
  private readonly logger = new Logger(DemoCaseBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentOrchestrator: DemoAgentOrchestratorService,
  ) {}

  async onEligibilityCompleted(params: {
    tenantId: string;
    visitId: string;
    eligibilityCheckId: string;
    outcome: string;
    emiratesId?: string | null;
    /** Live pipeline runs PreauthAgent separately — skip MedicalNecessity side effects. */
    skipAgentOrchestrator?: boolean;
  }): Promise<{ caseId?: string; created?: boolean }> {
    if (!isDemoRunEnabled()) return {};
    if (!ELIGIBLE_OUTCOMES.has(params.outcome)) return {};

    const profile = params.emiratesId
      ? findDemoProfileByEmiratesId(params.emiratesId)
      : undefined;
    if (!profile) return {};

    const visit = await this.prisma.visit.findFirst({
      where: { id: params.visitId, tenantId: params.tenantId },
      include: { coverage: { include: { payer: true } } },
    });
    if (!visit?.coverageId || !visit.patientId) return {};

    const existing = await this.prisma.case.findFirst({
      where: { tenantId: params.tenantId, visitId: params.visitId, deletedAt: null },
    });
    if (existing) {
      await this.syncEligibilityReference(existing.id, params.eligibilityCheckId);
      return { caseId: existing.id, created: false };
    }

    const caseId = await this.createCaseShell({
      tenantId: params.tenantId,
      visitId: params.visitId,
      patientId: visit.patientId,
      coverageId: visit.coverageId,
      payerId: visit.coverage!.payerId,
      eligibilityCheckId: params.eligibilityCheckId,
      profile,
      department: visit.department,
      requestedCptCode: visit.requestedCptCode,
    });

    if (!params.skipAgentOrchestrator) {
      await this.agentOrchestrator.onCaseBootstrapped({
        tenantId: params.tenantId,
        caseId,
        visitId: params.visitId,
        eligibilityCheckId: params.eligibilityCheckId,
      });
    }

    return { caseId, created: true };
  }

  private async syncEligibilityReference(caseId: string, eligibilityCheckId: string): Promise<void> {
    await this.prisma.case.update({
      where: { id: caseId },
      data: { eligibilityReference: eligibilityCheckId },
    });
  }

  private async createCaseShell(input: {
    tenantId: string;
    visitId: string;
    patientId: string;
    coverageId: string;
    payerId: string;
    eligibilityCheckId: string;
    profile: DemoPatientProfile;
    department: string;
    requestedCptCode: string;
  }): Promise<string> {
    const facts = input.profile.clinicalFacts;
    const caseRef = `DEMO-${input.profile.key}-${Date.now().toString(36).toUpperCase()}`;
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const encounter = await tx.encounter.create({
        data: {
          tenantId: input.tenantId,
          patientId: input.patientId,
          facilityId: DEMO_RUN_FACILITY_ID,
          clinicianId: 'DHA-P-1234567',
          encounterType: 'Outpatient',
          startAt: now,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      const note = await tx.consultationNote.create({
        data: {
          tenantId: input.tenantId,
          visitId: input.visitId,
          encounterId: encounter.id,
          status: 'SIGNED',
          signedAt: now,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      const serviceOrder = await tx.serviceOrder.create({
        data: {
          tenantId: input.tenantId,
          visitId: input.visitId,
          encounterId: encounter.id,
          noteId: note.id,
          code: facts.cptCode,
          description: 'Demo established patient visit',
          orderedById: DEMO_RUN_APP_USER_ID,
          orderedAt: now,
          authRequirement: facts.authRequired ? 'REQUIRED' : 'NOT_REQUIRED',
          authorizationNumber: facts.priorAuthNumber ?? null,
          releaseState: facts.docReady ? 'RELEASED' : 'BLOCKED',
          units: facts.billedUnits ?? 1,
          performedAt: now,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      const authRequest = await tx.authorizationRequest.create({
        data: {
          tenantId: input.tenantId,
          serviceOrderId: serviceOrder.id,
          requirement: facts.authRequired ? 'REQUIRED' : 'NOT_REQUIRED',
          reviewStatus: 'PENDING',
          submissionStatus: 'NOT_READY',
          payerDecision: 'PENDING',
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      if (facts.missingDocLabels?.length) {
        for (const label of facts.missingDocLabels) {
          await tx.documentRequirement.create({
            data: {
              tenantId: input.tenantId,
              authorizationRequestId: authRequest.id,
              label,
              state: DocumentState.MISSING,
              createdBy: 'demo_run',
              updatedBy: 'demo_run',
            },
          });
        }
      }

      const kase = await tx.case.create({
        data: {
          tenantId: input.tenantId,
          caseRef,
          payerId: input.payerId,
          coverageId: input.coverageId,
          visitId: input.visitId,
          patientId: input.patientId,
          encounterId: encounter.id,
          consultationNoteId: note.id,
          serviceSummary: `${input.profile.patientName} — ${facts.cptCode}`,
          workflowStep: 'Pre-Authorization',
          riskLevel: 'LOW',
          readinessScore: 0,
          agentDecision: 'PENDING',
          agentExplanation: 'Demo case bootstrapped; agent decisions not run yet.',
          slaMinutesRemaining: 480,
          status: CaseStatus.Approved,
          submissionStatus: CaseSubmissionStatus.NotReady,
          eligibilityReference: input.eligibilityCheckId,
          overrideReason: mergeDemoRunState(null, {
            profileKey: input.profile.key,
            eraIteration: 0,
          }) as Prisma.InputJsonValue,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      await tx.diagnosis.create({
        data: {
          tenantId: input.tenantId,
          caseId: kase.id,
          encounterId: encounter.id,
          code: facts.diagnosisCode,
          description: facts.diagnosisDescription,
          type: DiagnosisType.Principal,
          isPrimary: true,
          ordinal: 1,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      await tx.serviceLine.create({
        data: {
          tenantId: input.tenantId,
          caseId: kase.id,
          encounterId: encounter.id,
          activityId: 'ACT-DEMO-1',
          code: facts.cptCode,
          description: 'Established patient visit',
          quantity: facts.billedUnits ?? 1,
          netAed: new Prisma.Decimal(facts.netAed),
          requestedAmountAed: new Prisma.Decimal(facts.netAed),
          clinicianId: 'DHA-P-1234567',
          authRequired: facts.authRequired,
          priorAuthorizationId: facts.authRequired ? authRequest.id : null,
          docReady: facts.docReady,
          createdBy: 'demo_run',
          updatedBy: 'demo_run',
        },
      });

      await tx.eligibilityCheck.updateMany({
        where: { id: input.eligibilityCheckId, tenantId: input.tenantId },
        data: { caseId: kase.id },
      });

      this.logger.log(`Bootstrapped demo case ${kase.id} for ${input.profile.key}`);
      return kase.id;
    });
  }
}
