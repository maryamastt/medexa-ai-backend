import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { DenialsService } from '../denials/denials.service';
import { denialFePayload } from '../denials/denials.helpers';

/** Mirrors Django VarianceReasonCode for WP-85 routing guards. */
export const VarianceReasonCode = {
  CONTRACTUAL_WRITE_OFF: 'ContractualWriteOff',
  GENUINE_UNDERPAYMENT: 'GenuineUnderpayment',
  PAYER_ERROR: 'PayerError',
} as const;

@Injectable()
export class ReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly denials: DenialsService,
  ) {}

  status() {
    return {
      module: 'reconciliation',
      status: 'skeleton',
      message:
        'Module scaffolded — flag_variance not fully ported; routeToAppeal handoff to denials is available.',
      handoff: 'POST /reconciliation/variances/:varianceId/route-to-appeal',
    };
  }

  /**
   * WP-85 hook: route a denial-coded shortfall to DenialCase + draft Appeal.
   * Nest recon is still skeletal — this is the denials handoff only
   * (Django route_to_appeal), not full flag_variance.
   */
  async routeToAppeal(varianceId: string) {
    const variance = await this.prisma.variance.findFirst({
      where: { id: varianceId, deletedAt: null },
    });
    if (!variance) {
      throw new NotFoundException(`Variance ${varianceId} not found`);
    }

    if (variance.routedToAppeal) {
      return this.routeResult(varianceId, 'already_routed');
    }

    if (variance.reasonCode === VarianceReasonCode.CONTRACTUAL_WRITE_OFF) {
      return {
        routed: false,
        reason: 'contractual_write_off',
        variance_id: variance.id,
        denial: null,
        fe_case: null,
      };
    }

    let denialCode = variance.denialCodeId;
    if (!denialCode) {
      if (variance.reasonCode !== VarianceReasonCode.PAYER_ERROR) {
        return {
          routed: false,
          reason: 'no_denial_code',
          variance_id: variance.id,
          denial: null,
          fe_case: null,
        };
      }
      await this.prisma.denialCode.upsert({
        where: { code: 'PRCE-002' },
        create: {
          code: 'PRCE-002',
          description: 'Payer pricing / payment error',
          family: 'PRCE',
        },
        update: {},
      });
      denialCode = 'PRCE-002';
      await this.prisma.variance.update({
        where: { id: variance.id },
        data: { denialCodeId: denialCode },
      });
    }

    const denial = await this.denials.createDenialFromVariance(variance.id);
    const serialized = this.denials.serializeDenial(denial);

    return {
      routed: true,
      reason: 'routed',
      variance_id: variance.id,
      denial: serialized,
      fe_case: denialFePayload(denial),
    };
  }

  private async routeResult(varianceId: string, reason: string) {
    const variance = await this.prisma.variance.findUniqueOrThrow({
      where: { id: varianceId },
    });
    if (!variance.appealId) {
      return {
        routed: variance.routedToAppeal,
        reason,
        variance_id: variance.id,
        denial: null,
        fe_case: null,
      };
    }
    const denial = await this.prisma.denialCase.findFirst({
      where: { appeals: { some: { id: variance.appealId } } },
    });
    if (!denial) {
      throw new BadRequestException(
        'Variance marked routed but DenialCase not found',
      );
    }
    const full = await this.denials.getById(denial.id);
    return {
      routed: true,
      reason,
      variance_id: variance.id,
      denial: this.denials.serializeDenial(full),
      fe_case: denialFePayload(full),
    };
  }
}
