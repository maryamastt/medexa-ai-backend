import { BadRequestException, Injectable } from '@nestjs/common';
import { DictCpt } from '@prisma/client';

export type TimeBasedCptMetadata = {
  code: string;
  isTimeBased: boolean;
  timeMinimumMinutes: number | null;
  timeUnitMinutes: number | null;
};

/**
 * Resolves time-based CPT behavior exclusively from dict_cpt metadata.
 * No runtime hard-coded CPT list — unknown/unconfigured rows fail safe.
 */
@Injectable()
export class TimeBasedCptService {
  resolve(cpt: DictCpt): TimeBasedCptMetadata {
    if (!cpt.isTimeBased) {
      return {
        code: cpt.code,
        isTimeBased: false,
        timeMinimumMinutes: null,
        timeUnitMinutes: null,
      };
    }
    if (cpt.timeMinimumMinutes == null || cpt.timeUnitMinutes == null) {
      throw new BadRequestException(
        `CPT "${cpt.code}" is marked time-based but lacks time_minimum_minutes/time_unit_minutes metadata.`,
      );
    }
    return {
      code: cpt.code,
      isTimeBased: true,
      timeMinimumMinutes: cpt.timeMinimumMinutes,
      timeUnitMinutes: cpt.timeUnitMinutes,
    };
  }
}
