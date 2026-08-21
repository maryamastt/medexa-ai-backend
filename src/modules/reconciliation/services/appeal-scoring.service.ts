import { Injectable } from '@nestjs/common';
import { DenialFamily, VarianceReasonCode } from '../enums';

export const DENIAL_CODE_FAMILY: Record<string, string> = {
  'CO-45': 'contractual_write_off',
  'CO-42': 'contractual_write_off',
  'PR-45': 'contractual_write_off',
  'CO-50': 'denied',
  'CO-151': 'genuine_underpayment',
  'CO-16': 'payer_error',
  'CO-18': 'payer_error',
  'CO-22': 'payer_error',
  'OA-23': 'contractual_write_off',
};

export const ADJUSTMENT_REASON_FAMILY: Record<string, string> = {
  contractual_obligation: 'contractual_write_off',
  fee_schedule: 'contractual_write_off',
  medical_necessity: 'denied',
  authorization: 'payer_error',
  duplicate: 'payer_error',
  eligibility: 'payer_error',
};

export const REASON_CODE_FOR_FAMILY: Record<string, VarianceReasonCode> = {
  contractual_write_off: VarianceReasonCode.CONTRACTUAL_WRITE_OFF,
  denied: VarianceReasonCode.GENUINE_UNDERPAYMENT,
  genuine_underpayment: VarianceReasonCode.GENUINE_UNDERPAYMENT,
  payer_error: VarianceReasonCode.PAYER_ERROR,
};

export interface PriorityScoreBreakdown {
  total: number;
  urgency: number;
  value: number;
  winnability: number;
}

/**
 * Appeal priority scoring engine aligned with Medexa API Specification §5.9 / WP-91:
 * Composite Score = (0.50 * Urgency) + (0.30 * Value) + (0.20 * Winnability)
 */
@Injectable()
export class AppealScoringService {
  private readonly URGENCY_WEIGHT = 0.5;
  private readonly VALUE_WEIGHT = 0.3;
  private readonly WINNABILITY_WEIGHT = 0.2;

  familyForLine(denialCode?: string | null, adjustmentReason?: string | null): string | null {
    const code = (denialCode ?? '').trim().toUpperCase();
    if (code && DENIAL_CODE_FAMILY[code]) {
      return DENIAL_CODE_FAMILY[code];
    }
    const adj = (adjustmentReason ?? '').trim().toLowerCase();
    if (adj && ADJUSTMENT_REASON_FAMILY[adj]) {
      return ADJUSTMENT_REASON_FAMILY[adj];
    }
    return null;
  }

  reasonCodeForLine(denialCode?: string | null, adjustmentReason?: string | null): VarianceReasonCode {
    const family = this.familyForLine(denialCode, adjustmentReason);
    if (!family) return VarianceReasonCode.PAYER_ERROR;
    return REASON_CODE_FOR_FAMILY[family] ?? VarianceReasonCode.PAYER_ERROR;
  }

  mapFamilyToDenialFamily(family: string | null): DenialFamily {
    switch (family) {
      case 'denied':
        return DenialFamily.CODE;
      case 'contractual_write_off':
        return DenialFamily.COV;
      case 'payer_error':
        return DenialFamily.AUTH;
      default:
        return DenialFamily.CODE;
    }
  }

  appealWindowDays(tenantSettings?: Record<string, unknown>): number {
    if (tenantSettings && typeof tenantSettings.appealWindowDays === 'number') {
      return tenantSettings.appealWindowDays;
    }
    return 30;
  }

  urgencyScore(params: { daysRemaining: number; windowDays: number }): number {
    const { daysRemaining, windowDays } = params;
    if (windowDays <= 0) return 100.0;
    const consumed = (windowDays - Math.max(daysRemaining, 0)) / windowDays;
    return this.clampPercentage(consumed * 100.0);
  }

  valueScore(amountAed: number, ceilingAed = 10000.0): number {
    if (ceilingAed <= 0) return 0.0;
    return this.clampPercentage((amountAed / ceilingAed) * 100.0);
  }

  winnabilityScore(payerApprovalRate?: number | null): number {
    if (payerApprovalRate === undefined || payerApprovalRate === null) {
      return 50.0;
    }
    return this.clampPercentage(payerApprovalRate);
  }

  calculateScore(params: {
    amountAed: number;
    daysRemaining: number;
    windowDays: number;
    payerApprovalRate?: number | null;
    valueCeilingAed?: number;
  }): PriorityScoreBreakdown {
    const urgency = this.urgencyScore({
      daysRemaining: params.daysRemaining,
      windowDays: params.windowDays,
    });
    const value = this.valueScore(params.amountAed, params.valueCeilingAed ?? 10000.0);
    const winnability = this.winnabilityScore(params.payerApprovalRate);

    const total = this.clampPercentage(
      urgency * this.URGENCY_WEIGHT +
        value * this.VALUE_WEIGHT +
        winnability * this.WINNABILITY_WEIGHT,
    );

    return {
      total: Math.round(total * 100) / 100,
      urgency: Math.round(urgency * 100) / 100,
      value: Math.round(value * 100) / 100,
      winnability: Math.round(winnability * 100) / 100,
    };
  }

  private clampPercentage(val: number): number {
    return Math.min(100.0, Math.max(0.0, val));
  }
}
