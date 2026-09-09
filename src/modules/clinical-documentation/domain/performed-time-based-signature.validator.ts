import { BadRequestException } from '@nestjs/common';
import { DictCpt } from '@prisma/client';
import { TimeBasedCptMetadata, TimeBasedCptService } from '../../service-orders/services/time-based-cpt.service';

export type PerformedOrderForSignature = {
  code: string;
  performedAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  measuredMinutes: number | null;
  units: number | null;
  cptCode: DictCpt;
};

export type PerformedTimeSignatureValidation = {
  valid: boolean;
  blockingReasons: string[];
};

/**
 * WP-171 — performed time-based service gate for legal signature.
 * DictCpt metadata is authoritative; below-minimum measured spans block signing.
 */
export function validatePerformedOrdersForSignature(
  orders: PerformedOrderForSignature[],
  timeBasedCpt: Pick<TimeBasedCptService, 'resolve'>,
): PerformedTimeSignatureValidation {
  const blockingReasons: string[] = [];
  let valid = true;
  const performed = orders.filter((order) => order.performedAt != null);

  for (const order of performed) {
    let timing: TimeBasedCptMetadata;
    try {
      timing = timeBasedCpt.resolve(order.cptCode);
    } catch (error) {
      valid = false;
      const message =
        error instanceof BadRequestException
          ? error.message
          : `CPT "${order.code}" timing metadata is unavailable.`;
      blockingReasons.push(message);
      continue;
    }

    if (!timing.isTimeBased) {
      if (order.units == null) {
        valid = false;
        blockingReasons.push(`Performed service order ${order.code} is missing billable units.`);
      }
      continue;
    }

    if (!order.startedAt || !order.endedAt) {
      valid = false;
      blockingReasons.push(
        `Performed time-based service ${order.code} is missing a measured start/end span.`,
      );
      continue;
    }
    if (order.measuredMinutes == null) {
      valid = false;
      blockingReasons.push(
        `Performed time-based service ${order.code} is missing measured duration.`,
      );
      continue;
    }
    if (timing.timeMinimumMinutes == null || timing.timeUnitMinutes == null) {
      valid = false;
      blockingReasons.push(
        `Performed time-based service ${order.code} lacks authoritative DictCpt timing metadata.`,
      );
      continue;
    }
    if (order.measuredMinutes < timing.timeMinimumMinutes) {
      valid = false;
      blockingReasons.push(
        `Performed time-based service ${order.code} measured ${order.measuredMinutes} minutes is below CPT minimum ${timing.timeMinimumMinutes}.`,
      );
      continue;
    }
    if (order.units == null || order.units < 1) {
      valid = false;
      blockingReasons.push(
        `Performed time-based service ${order.code} requires valid billable units at or above the CPT minimum.`,
      );
    }
  }

  return { valid, blockingReasons };
}
