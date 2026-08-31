import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { evaluateReleaseGate } from '../domain/release-gate';
import { ReleaseState } from '../constants/preauth-enums';

/**
 * Applies the release gate to the ServiceOrder — WP-173.
 *
 * Finding C6 lived here: this service computed the requested release state
 * from the presence of an authorization number, which no `NotRequired` order
 * ever has. It now passes the determination to the gate and lets the gate
 * derive the outcome, so the decision lives in one testable pure function.
 */
@Injectable()
export class ReleaseGateService {
  private readonly logger = new Logger(ReleaseGateService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async syncOrderFromAuth(input: {
    tenantId: string;
    serviceOrderId: string;
    requirement: string;
    authorizationNumber?: string | null;
    payerDecision?: string | null;
    actor: string;
    /** Explicit hold (e.g. patient-side). May tighten, never widen. */
    requestedReleaseState?: string;
  }) {
    if (!this.prisma?.enabled) return null;

    const order = await this.prisma.db.serviceOrder.findFirst({
      where: {
        id: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
    });
    if (!order) return null;

    const gate = evaluateReleaseGate({
      authRequirement: input.requirement,
      authorizationNumber: input.authorizationNumber ?? order.authorizationNumber,
      payerDecision: input.payerDecision,
      requestedReleaseState: input.requestedReleaseState,
    });

    /*
      HLD §7 wants the gate decision *on the record*, not only in a log line.

      This was the gap: the columns `release_block_code`, `release_block_reason`
      and `release_evaluated_at` were added by the
      `20260826010000_l2_criterion_and_release_reason` migration and then never
      written, so the only trace of why an order was held was a log entry with no
      tenant scoping, no retention guarantee, and no way to answer "why is this
      order blocked?" from the API. A decision you cannot reproduce from the
      database is not an auditable decision.

      The reason is persisted for a *released* order too, with the code that
      released it. Recording only failures would leave a release indistinguishable
      from an order the gate never evaluated.
    */
    this.logger.log(
      `release-gate order=${input.serviceOrderId} requirement=${input.requirement} ` +
        `→ ${gate.releaseState} (${gate.code})`,
    );

    return this.prisma.db.serviceOrder.update({
      where: { id: order.id },
      data: {
        authRequirement: input.requirement,
        authorizationNumber:
          input.authorizationNumber ?? order.authorizationNumber,
        // `allowed` and `releaseState` agree by construction; the redundant
        // guard is kept so a future gate change cannot release by accident.
        releaseState: gate.allowed ? gate.releaseState : ReleaseState.BLOCKED,
        releaseBlockCode: gate.code,
        releaseBlockReason: gate.reason,
        releaseEvaluatedAt: new Date(),
        updatedBy: input.actor,
      },
    });
  }
}
