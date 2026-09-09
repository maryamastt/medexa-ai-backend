import { Injectable, Optional } from '@nestjs/common';
import { EligibilityOutcome as ApiEligibilityOutcome } from '../eligibility.types';
import { EligibilityError } from '../eligibility.error';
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

export type DownstreamHandoffStatus =
  | 'READY'
  | 'DEFERRED'
  | 'BLOCKED'
  | 'REVIEW';

export type DownstreamHandoffReason =
  | 'MISSING_CASE'
  | 'MISSING_CASE_PREREQUISITES'
  | 'MISSING_SERVICE_ORDER'
  | 'MISSING_AUTHORIZATION_REQUEST'
  | 'UNPROVABLE_AUTHORIZATION_CONTEXT'
  | 'NOT_ELIGIBLE'
  | 'PENDING'
  | 'AMBIGUOUS'
  | 'BYPASS_DEFERRED'
  | 'CANONICAL_SYNC_FAILED'
  | 'PRISMA_UNAVAILABLE'
  | string;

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
  status: DownstreamHandoffStatus;
  authorizationRequestId?: string;
  caseId?: string;
  reused: boolean;
  reason: DownstreamHandoffReason;
}

/**
 * Eligibility → downstream discovery boundary (no clinical record creation).
 *
 * Mandatory: sync Prisma Visit.eligibilityState + eligibilityReference.
 * Optional: discover existing Case / AuthorizationRequest; never invent them.
 */
@Injectable()
export class EligibilityDownstreamHandoffService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * Sync canonical Prisma Visit then discover (never create) downstream records.
   * Throws EligibilityError CANONICAL_ELIGIBILITY_SYNC_FAILED if Visit sync fails.
   */
  async execute(
    input: EligibilityDownstreamHandoffInput,
  ): Promise<EligibilityDownstreamHandoffResult> {
    if (
      !this.prisma ||
      !process.env.DATABASE_URL ||
      typeof this.prisma.$transaction !== 'function'
    ) {
      throw new EligibilityError(
        'CANONICAL_ELIGIBILITY_SYNC_FAILED',
        'Canonical Prisma Visit sync unavailable (database not configured).',
        503,
        [
          {
            visitId: input.visitId,
            eligibilityCheckId: input.eligibilityCheckId,
            reason: 'PRISMA_UNAVAILABLE',
          },
        ],
      );
    }

    let synced = false;
    try {
      await this.syncCanonicalVisit(input);
      synced = true;
    } catch (err) {
      console.error('syncCanonicalVisit failed:', err);
      if (err instanceof EligibilityError) throw err;
      throw new EligibilityError(
        'CANONICAL_ELIGIBILITY_SYNC_FAILED',
        'Canonical Prisma Visit eligibility synchronization failed.',
        503,
        [
          {
            visitId: input.visitId,
            eligibilityCheckId: input.eligibilityCheckId,
            reason: err instanceof Error ? err.message : String(err),
          },
        ],
      );
    }

    if (!synced) {
      throw new EligibilityError(
        'CANONICAL_ELIGIBILITY_SYNC_FAILED',
        'Canonical Prisma Visit eligibility synchronization did not complete.',
        503,
        [
          {
            visitId: input.visitId,
            eligibilityCheckId: input.eligibilityCheckId,
          },
        ],
      );
    }

    return this.discoverDownstream(input);
  }

  /** Idempotent Prisma Visit sync only (retry recovery). */
  async syncCanonicalVisit(
    input: Pick<
      EligibilityDownstreamHandoffInput,
      'tenantId' | 'visitId' | 'eligibilityCheckId' | 'outcome' | 'department'
    >,
  ): Promise<void> {
    if (
      !this.prisma ||
      !process.env.DATABASE_URL ||
      typeof this.prisma.$transaction !== 'function'
    ) {
      throw new EligibilityError(
        'CANONICAL_ELIGIBILITY_SYNC_FAILED',
        'Canonical Prisma Visit sync unavailable (database not configured).',
        503,
        [
          {
            visitId: input.visitId,
            eligibilityCheckId: input.eligibilityCheckId,
            reason: 'PRISMA_UNAVAILABLE',
          },
        ],
      );
    }

    const prismaState = toPrismaVisitEligibilityState(input.outcome);

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          department: string;
          eligibility_reference: string | null;
        }>
      >`
        SELECT id, department, eligibility_reference
        FROM visit
        WHERE id = ${input.visitId}::uuid
          AND tenant_id = ${input.tenantId}::uuid
        LIMIT 1
      `;
      const visit = rows[0];
      if (!visit) {
        throw new Error(
          `HANDOFF_VISIT_NOT_FOUND: visit ${input.visitId} missing in Prisma for tenant ${input.tenantId}`,
        );
      }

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

      // Write PascalCase canonical values as text so sync works whether the
      // physical column is Prisma EligibilityOutcome enum or TypeORM varchar.
      const updated = await tx.$executeRaw`
        UPDATE visit
        SET
          eligibility_state = ${String(prismaState)},
          eligibility_reference = ${input.eligibilityCheckId},
          updated_at = NOW()
        WHERE id = ${input.visitId}::uuid
          AND tenant_id = ${input.tenantId}::uuid
      `;
      if (Number(updated) < 1) {
        throw new Error(
          `HANDOFF_VISIT_UPDATE_FAILED: visit ${input.visitId} not updated for tenant ${input.tenantId}`,
        );
      }
    });
  }

  private async discoverDownstream(
    input: EligibilityDownstreamHandoffInput,
  ): Promise<EligibilityDownstreamHandoffResult> {
    const base: EligibilityDownstreamHandoffResult = {
      visitId: input.visitId,
      eligibilityCheckId: input.eligibilityCheckId,
      eligibilityState: input.outcome,
      route: 'BLOCKED',
      status: 'BLOCKED',
      reused: false,
      reason: '',
    };

    if (
      input.outcome === ApiEligibilityOutcome.NOT_ELIGIBLE ||
      input.outcome === 'NOT_ELIGIBLE' ||
      input.outcome === 'NotEligible'
    ) {
      return {
        ...base,
        route: 'BLOCKED',
        status: 'BLOCKED',
        reason: 'NOT_ELIGIBLE',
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
        status: 'REVIEW',
        reason: 'AMBIGUOUS',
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
        status: 'BLOCKED',
        reason: 'PENDING',
      };
    }

    if (!isPassingEligibilityState(input.outcome)) {
      return {
        ...base,
        route: 'BLOCKED',
        status: 'BLOCKED',
        reason: `Outcome ${input.outcome} does not pass eligibility gate.`,
      };
    }

    const isBypass =
      input.outcome === ApiEligibilityOutcome.BYPASSED ||
      input.outcome === 'BYPASSED' ||
      input.outcome === 'Bypassed';
    const authRequired = input.authRequired === true && !isBypass;

    if (authRequired) {
      return this.discoverPreAuth(input, base);
    }
    return this.discoverCase(input, base, isBypass);
  }

  private async discoverCase(
    input: EligibilityDownstreamHandoffInput,
    base: EligibilityDownstreamHandoffResult,
    isBypass: boolean,
  ): Promise<EligibilityDownstreamHandoffResult> {
    try {
      const existing = await this.prisma!.case.findFirst({
        where: {
          tenantId: input.tenantId,
          visitId: input.visitId,
          eligibilityReference: input.eligibilityCheckId,
          deletedAt: null,
        },
      });

      if (existing) {
        return {
          ...base,
          route: 'CASE',
          status: 'READY',
          caseId: existing.id,
          reused: true,
          reason: isBypass
            ? 'Existing Case matched bypass EligibilityCheck reference.'
            : 'Existing Case matched Visit + EligibilityCheck reference.',
        };
      }
    } catch {
      // Legacy DBs may lack case.eligibility_reference — Eligibility still valid.
      return {
        ...base,
        route: 'CASE',
        status: 'DEFERRED',
        caseId: undefined,
        reused: false,
        reason: 'MISSING_CASE_PREREQUISITES',
      };
    }

    return {
      ...base,
      route: 'CASE',
      status: 'DEFERRED',
      caseId: undefined,
      reused: false,
      reason: isBypass ? 'BYPASS_DEFERRED' : 'MISSING_CASE',
    };
  }

  /**
   * Discover AuthorizationRequest only when provenance proves current check.
   * Schema has no eligibilityCheckId FK — use topFactors JSON provenance written
   * by legitimate clinical PreAuth flows, never invent records here.
   */
  private async discoverPreAuth(
    input: EligibilityDownstreamHandoffInput,
    base: EligibilityDownstreamHandoffResult,
  ): Promise<EligibilityDownstreamHandoffResult> {
    try {
      const orders = await this.prisma!.serviceOrder.findMany({
        where: {
          tenantId: input.tenantId,
          visitId: input.visitId,
          deletedAt: null,
          authorizationRequest: { some: {} },
        },
        include: {
          authorizationRequest: true,
        },
        orderBy: { createdAt: 'asc' },
      });

      if (!orders.length) {
        return {
          ...base,
          route: 'PREAUTH',
          status: 'DEFERRED',
          reused: false,
          reason: 'MISSING_SERVICE_ORDER',
        };
      }

      for (const order of orders) {
        const auths = Array.isArray(order.authorizationRequest)
          ? order.authorizationRequest
          : order.authorizationRequest
            ? [order.authorizationRequest]
            : [];
        for (const auth of auths) {
          if (this.authorizationProvesEligibilityCheck(auth.topFactors, input)) {
            return {
              ...base,
              route: 'PREAUTH',
              status: 'READY',
              authorizationRequestId: auth.id,
              reused: true,
              reason:
                'Existing AuthorizationRequest provenance matches current EligibilityCheck.',
            };
          }
        }
      }

      return {
        ...base,
        route: 'PREAUTH',
        status: 'DEFERRED',
        reused: false,
        reason: 'UNPROVABLE_AUTHORIZATION_CONTEXT',
      };
    } catch {
      return {
        ...base,
        route: 'PREAUTH',
        status: 'DEFERRED',
        reused: false,
        reason: 'MISSING_SERVICE_ORDER',
      };
    }
  }

  private authorizationProvesEligibilityCheck(
    topFactors: unknown,
    input: EligibilityDownstreamHandoffInput,
  ): boolean {
    let factors: unknown = topFactors;
    if (typeof factors === 'string') {
      try {
        factors = JSON.parse(factors) as unknown;
      } catch {
        return false;
      }
    }
    if (!Array.isArray(factors)) return false;
    return factors.some((item) => {
      if (!item || typeof item !== 'object') return false;
      const row = item as Record<string, unknown>;
      return (
        row.eligibilityCheckId === input.eligibilityCheckId &&
        (row.department === undefined ||
          String(row.department).normalize('NFKC').trim().toLocaleLowerCase() ===
            input.department.normalize('NFKC').trim().toLocaleLowerCase())
      );
    });
  }
}
