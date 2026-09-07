import { BadRequestException, Injectable } from '@nestjs/common';
import { TimeBasedCptMetadata } from './time-based-cpt.service';

export type UnitCalculationResult = {
  units: number | null;
  belowMinimumBillable: boolean;
};

@Injectable()
export class TimeBasedUnitsService {
  /**
   * Validates clinician timestamps before persistence.
   * measuredMinutes is always sourced from the DB generated column after write.
   */
  assertValidSpan(startedAt: Date, endedAt: Date): void {
    if (endedAt.getTime() < startedAt.getTime()) {
      throw new BadRequestException('endedAt cannot be before startedAt.');
    }
  }

  /**
   * Deterministic unit calculation from persisted DB measuredMinutes + DictCpt metadata.
   * Rounding rule (retained): max(1, round(measuredMinutes / timeUnitMinutes)) when above minimum.
   */
  calculateUnits(
    isTimeBased: boolean,
    measuredMinutes: number | null,
    metadata: Pick<TimeBasedCptMetadata, 'timeMinimumMinutes' | 'timeUnitMinutes'>,
  ): UnitCalculationResult {
    if (!isTimeBased) {
      return {
        units: 1,
        belowMinimumBillable: false,
      };
    }
    if (measuredMinutes == null) {
      return {
        units: null,
        belowMinimumBillable: false,
      };
    }
    const minimum = metadata.timeMinimumMinutes;
    const unitMinutes = metadata.timeUnitMinutes;
    if (minimum == null || unitMinutes == null) {
      throw new BadRequestException('Time-based CPT metadata is incomplete.');
    }
    if (measuredMinutes < minimum) {
      return {
        units: null,
        belowMinimumBillable: true,
      };
    }
    return {
      units: Math.max(1, Math.round(measuredMinutes / unitMinutes)),
      belowMinimumBillable: false,
    };
  }
}
