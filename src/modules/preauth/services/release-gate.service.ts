import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { ReleaseState } from '../constants/preauth-enums';
import { evaluateServiceOrderRelease } from '../../service-orders/domain/service-order-release.evaluator';

/**
 * Applies the release gate to the ServiceOrder — WP-173 + WP-174.
 *
 * WP-173 C6 (NotRequired releases) remains in `evaluateReleaseGate`.
 * WP-174 patient notification rules are applied via `evaluateServiceOrderRelease`
 * so payer approval alone cannot persist Released when notification is required.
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

    const gate = evaluateServiceOrderRelease({
      authRequirement: input.requirement,
      authorizationNumber: input.authorizationNumber ?? order.authorizationNumber,
      payerDecision: input.payerDecision,
      patientNotifiedAt: order.patientNotifiedAt,
      patientDecision: order.patientDecision,
      releaseBlockCode: order.releaseBlockCode,
      requestedReleaseState: input.requestedReleaseState,
    });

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
        releaseState: gate.allowed ? gate.releaseState : ReleaseState.BLOCKED,
        releaseBlockCode: gate.code,
        releaseBlockReason: gate.reason,
        releaseEvaluatedAt: new Date(),
        updatedBy: input.actor,
      },
    });
  }
}
