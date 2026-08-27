import { Injectable, Logger, Optional } from '@nestjs/common';
import { EligibilityOutcome as ApiEligibilityOutcome } from '../eligibility.types';
import { buildCaseEligibilityHandoff } from './eligibility-case-handoff';
import {
  isPassingEligibilityState,
  toPrismaVisitEligibilityState,
} from './eligibility-outcome-sync';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

export type DownstreamHandoffRoute =
  | 'PREAUTH'
  | 'CASE'
  | 'BLOCKED'
  | 'REVIEW';

export interface EligibilityDownstreamHandoffInput {
  tenantId: string;
  visitId: string;
  eligibilityCheckId: string;
  outcome: string;
  department: string;
  authRequired: boolean | null;
  coverageId: string | null;
  payerId: string | null;
  patientId: string;
  facilityId: string;
  requestedCptCode: string;
  serviceDescription: string;
  actorUserId: string;
  bypassId?: string | null;
}

export interface EligibilityDownstreamHandoffResult {
  visitId: string;
  eligibilityCheckId: string;
  eligibilityState: string;
  route: DownstreamHandoffRoute;
  authorizationRequestId?: string;
  caseId?: string;
  reused: boolean;
  reason: string;
}

/**
 * Canonical Eligibility → PreAuth/Case boundary.
 *
 * Source of truth for downstream claim gating: Prisma Visit.eligibilityState
 * + Visit.eligibilityReference (= EligibilityCheck.id).
 *
 * EligibilityCheck rows may still be written by TypeORM; this service syncs
 * Prisma Visit and creates/reuses Case or AuthorizationRequest.
 */
@Injectable()
export class EligibilityDownstreamHandoffService {
  private readonly logger = new Logger(EligibilityDownstreamHandoffService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async execute(
    input: EligibilityDownstreamHandoffInput,
  ): Promise<EligibilityDownstreamHandoffResult> {
    const prismaState = toPrismaVisitEligibilityState(input.outcome);
    const base: EligibilityDownstreamHandoffResult = {
      visitId: input.visitId,
      eligibilityCheckId: input.eligibilityCheckId,
      eligibilityState: input.outcome,
      route: this.routeFor(input.outcome, input.authRequired),
      reused: false,
      reason: '',
    };

    if (!this.prisma || !process.env.DATABASE_URL) {
      base.reason = 'Prisma unavailable; Visit sync / downstream create skipped.';
      return base;
    }

    return this.prisma.$transaction(async (tx) => {
      const visit = await tx.visit.findFirst({
        where: {
          id: input.visitId,
          tenantId: input.tenantId,
          deletedAt: null,
        },
      });
      if (!visit) {
        throw new Error(
          `HANDOFF_VISIT_NOT_FOUND: visit ${input.visitId} missing in Prisma for tenant ${input.tenantId}`,
        );
      }

      // Prove department-scoped reference (WP-168) before mutating.
      const visitDept = visit.department.normalize('NFKC').trim().replace(/\s+/g, ' ');
      const checkDept = input.department.normalize('NFKC').trim().replace(/\s+/g, ' ');
      if (visitDept.toLocaleLowerCase() !== checkDept.toLocaleLowerCase()) {
        throw new Error(
          `ELIGIBILITY_DEPARTMENT_MISMATCH: visit "${visit.department}" vs check "${input.department}"`,
        );
      }
      buildCaseEligibilityHandoff(
        {
          id: visit.id,
          department: visit.department,
          eligibilityReference: input.eligibilityCheckId,
          eligibilityState: input.outcome,
        },
        {
          id: input.eligibilityCheckId,
          visitId: input.visitId,
          department: visit.department,
          outcome: input.outcome,
          caseId: null,
        },
      );

      await tx.visit.update({
        where: { id: visit.id },
        data: {
          eligibilityState: prismaState,
          eligibilityReference: input.eligibilityCheckId,
        },
      });

      if (
        input.outcome === ApiEligibilityOutcome.NOT_ELIGIBLE ||
        input.outcome === 'NOT_ELIGIBLE' ||
        input.outcome === 'NotEligible'
      ) {
        return {
          ...base,
          route: 'BLOCKED',
          reason: 'NOT_ELIGIBLE: Case/PreAuth/Claim progression blocked.',
        };
      }
      if (
        input.outcome === ApiEligibilityOutcome.AMBIGUOUS ||
        input.outcome === 'AMBIGUOUS' ||
        input.outcome === 'Ambiguous'
      ) {
        return {
          ...base,
          route: 'REVIEW',
          reason: 'AMBIGUOUS: remains in reviewer workflow; no Case/PreAuth.',
        };
      }
      if (
        input.outcome === ApiEligibilityOutcome.PENDING ||
        input.outcome === 'PENDING' ||
        input.outcome === 'Pending'
      ) {
        return {
          ...base,
          route: 'BLOCKED',
          reason: 'PENDING: never treated as pass; no Case/PreAuth.',
        };
      }

      if (!isPassingEligibilityState(input.outcome)) {
        return {
          ...base,
          route: 'BLOCKED',
          reason: `Outcome ${input.outcome} does not pass eligibility gate.`,
        };
      }

      const authRequired = input.authRequired === true;
      const isBypass =
        input.outcome === ApiEligibilityOutcome.BYPASSED ||
        input.outcome === 'BYPASSED' ||
        input.outcome === 'Bypassed';

      if (authRequired && !isBypass) {
        const preauth = await this.ensurePreAuth(tx, input);
        return {
          ...base,
          route: 'PREAUTH',
          authorizationRequestId: preauth.authorizationRequestId,
          reused: preauth.reused,
          reason: preauth.reused
            ? 'Reused existing AuthorizationRequest for visit+check.'
            : 'Created AuthorizationRequest for auth-required eligible Visit.',
        };
      }

      const caseResult = await this.ensureCase(tx, input, isBypass);
      return {
        ...base,
        route: 'CASE',
        caseId: caseResult.caseId,
        reused: caseResult.reused,
        reason: caseResult.reused
          ? 'Reused existing Case for visit+eligibilityReference.'
          : isBypass
            ? 'Created Case for emergency BYPASSED Visit (bypass audit retained).'
            : 'Created Case for eligible Visit (no auth required).',
      };
    });
  }

  private routeFor(
    outcome: string,
    authRequired: boolean | null,
  ): DownstreamHandoffRoute {
    if (
      outcome === ApiEligibilityOutcome.AMBIGUOUS ||
      outcome === 'AMBIGUOUS' ||
      outcome === 'Ambiguous'
    ) {
      return 'REVIEW';
    }
    if (
      outcome === ApiEligibilityOutcome.NOT_ELIGIBLE ||
      outcome === 'NOT_ELIGIBLE' ||
      outcome === 'NotEligible' ||
      outcome === ApiEligibilityOutcome.PENDING ||
      outcome === 'PENDING' ||
      outcome === 'Pending'
    ) {
      return 'BLOCKED';
    }
    if (
      outcome === ApiEligibilityOutcome.BYPASSED ||
      outcome === 'BYPASSED' ||
      outcome === 'Bypassed'
    ) {
      return 'CASE';
    }
    if (
      (outcome === ApiEligibilityOutcome.ELIGIBLE ||
        outcome === 'ELIGIBLE' ||
        outcome === 'Eligible') &&
      authRequired === true
    ) {
      return 'PREAUTH';
    }
    return 'CASE';
  }

  private async ensurePreAuth(
    tx: PrismaTx,
    input: EligibilityDownstreamHandoffInput,
  ): Promise<{ authorizationRequestId: string; reused: boolean }> {
    const existingOrder = await tx.serviceOrder.findFirst({
      where: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        deletedAt: null,
        authRequestId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existingOrder?.authRequestId) {
      return {
        authorizationRequestId: existingOrder.authRequestId,
        reused: true,
      };
    }

    const encounter = await this.ensureEncounter(tx, input);
    const cpt = input.requestedCptCode?.trim() || '99213';
    await tx.dictCpt.upsert({
      where: { code: cpt },
      create: {
        code: cpt,
        description: input.serviceDescription || cpt,
        active: true,
      },
      update: { active: true },
    });

    const orderedById = await this.resolveActorUserId(tx, input);
    let order = await tx.serviceOrder.findFirst({
      where: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        code: cpt,
        deletedAt: null,
      },
    });
    if (!order) {
      order = await tx.serviceOrder.create({
        data: {
          tenantId: input.tenantId,
          visitId: input.visitId,
          encounterId: encounter.id,
          code: cpt,
          description: input.serviceDescription || cpt,
          orderedById,
          orderedAt: new Date(),
          authRequirement: 'REQUIRED',
          releaseState: 'BLOCKED',
          createdBy: 'eligibility-downstream-handoff',
          updatedBy: 'eligibility-downstream-handoff',
        },
      });
    }

    if (order.authRequestId) {
      return { authorizationRequestId: order.authRequestId, reused: true };
    }

    const auth = await tx.authorizationRequest.create({
      data: {
        tenantId: input.tenantId,
        serviceOrderId: order.id,
        requirement: 'REQUIRED',
        reviewStatus: 'PENDING',
        submissionStatus: 'NOT_READY',
        payerDecision: 'PENDING',
        topFactors: [
          {
            source: 'eligibility-downstream-handoff',
            eligibilityCheckId: input.eligibilityCheckId,
            department: input.department,
          },
        ],
        createdBy: 'eligibility-downstream-handoff',
        updatedBy: 'eligibility-downstream-handoff',
      },
    });

    await tx.serviceOrder.update({
      where: { id: order.id },
      data: { authRequestId: auth.id },
    });

    return { authorizationRequestId: auth.id, reused: false };
  }

  private async ensureCase(
    tx: PrismaTx,
    input: EligibilityDownstreamHandoffInput,
    isBypass: boolean,
  ): Promise<{ caseId: string; reused: boolean }> {
    const existing = await tx.case.findFirst({
      where: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        eligibilityReference: input.eligibilityCheckId,
        deletedAt: null,
      },
    });
    if (existing) {
      await tx.eligibilityCheck
        .updateMany({
          where: {
            id: input.eligibilityCheckId,
            tenantId: input.tenantId,
          },
          data: { caseId: existing.id },
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Could not link EligibilityCheck.caseId (TypeORM-owned row may differ): ${String(err)}`,
          );
        });
      return { caseId: existing.id, reused: true };
    }

    const payerId = input.payerId;
    if (!payerId) {
      throw new Error(
        'HANDOFF_PAYER_REQUIRED: Case creation requires coverage.payerId',
      );
    }

    const encounter = await this.ensureEncounter(tx, input);
    const note = await this.ensureConsultationNote(tx, input, encounter.id);
    const caseRef = `ELIG-${input.visitId.replace(/-/g, '').slice(0, 8)}-${input.eligibilityCheckId.replace(/-/g, '').slice(0, 8)}`;

    const created = await tx.case.create({
      data: {
        tenantId: input.tenantId,
        caseRef,
        payerId,
        coverageId: input.coverageId,
        visitId: input.visitId,
        patientId: input.patientId,
        encounterId: encounter.id,
        consultationNoteId: note.id,
        serviceSummary: input.serviceDescription || 'Eligibility handoff case',
        workflowStep: isBypass ? 'EMERGENCY_BYPASS' : 'ELIGIBILITY',
        riskLevel: isBypass ? 'HIGH' : 'LOW',
        readinessScore: isBypass ? 80 : 100,
        agentDecision: isBypass ? 'BYPASS' : 'PROCEED',
        agentExplanation: isBypass
          ? `Emergency bypass retained; eligibilityCheckId=${input.eligibilityCheckId}; bypassId=${input.bypassId ?? 'n/a'}`
          : `Eligibility verified; eligibilityCheckId=${input.eligibilityCheckId}`,
        slaMinutesRemaining: 240,
        eligibilityReference: input.eligibilityCheckId,
        createdBy: 'eligibility-downstream-handoff',
        updatedBy: 'eligibility-downstream-handoff',
      },
    });

    await tx.encounter.update({
      where: { id: encounter.id },
      data: { caseId: created.id },
    });

    await tx.eligibilityCheck
      .updateMany({
        where: { id: input.eligibilityCheckId, tenantId: input.tenantId },
        data: { caseId: created.id },
      })
      .catch(() => undefined);

    return { caseId: created.id, reused: false };
  }

  private async ensureEncounter(
    tx: PrismaTx,
    input: EligibilityDownstreamHandoffInput,
  ) {
    const existing = await tx.encounter.findFirst({
      where: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return existing;
    return tx.encounter.create({
      data: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        patientId: input.patientId,
        coverageId: input.coverageId,
        facilityId: input.facilityId,
        startAt: new Date(),
        createdBy: 'eligibility-downstream-handoff',
        updatedBy: 'eligibility-downstream-handoff',
      },
    });
  }

  private async ensureConsultationNote(
    tx: PrismaTx,
    input: EligibilityDownstreamHandoffInput,
    encounterId: string,
  ) {
    const existing = await tx.consultationNote.findFirst({
      where: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return existing;
    return tx.consultationNote.create({
      data: {
        tenantId: input.tenantId,
        visitId: input.visitId,
        encounterId,
        status: 'DRAFT',
        noteKind: 'CONSULTATION',
        createdBy: 'eligibility-downstream-handoff',
        updatedBy: 'eligibility-downstream-handoff',
      },
    });
  }

  private async resolveActorUserId(
    tx: PrismaTx,
    input: EligibilityDownstreamHandoffInput,
  ): Promise<string> {
    if (input.actorUserId) {
      const byId = await tx.appUser.findFirst({
        where: { id: input.actorUserId, tenantId: input.tenantId, deletedAt: null },
      });
      if (byId) return byId.id;
    }
    const visit = await tx.visit.findFirst({
      where: { id: input.visitId, tenantId: input.tenantId },
      select: { checkedInById: true },
    });
    if (visit?.checkedInById) return visit.checkedInById;
    throw new Error(
      'HANDOFF_ACTOR_REQUIRED: AppUser required to order ServiceOrder / PreAuth',
    );
  }
}

type PrismaTx = {
  visit: PrismaService['visit'];
  case: PrismaService['case'];
  encounter: PrismaService['encounter'];
  consultationNote: PrismaService['consultationNote'];
  serviceOrder: PrismaService['serviceOrder'];
  authorizationRequest: PrismaService['authorizationRequest'];
  dictCpt: PrismaService['dictCpt'];
  appUser: PrismaService['appUser'];
  eligibilityCheck: PrismaService['eligibilityCheck'];
};
