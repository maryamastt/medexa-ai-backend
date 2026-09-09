import { Injectable } from '@nestjs/common';
import { Visit } from '../../encounters/entities/visit.entity';
import { PayerResult } from '../adapters/payer-adapter';
import {
  ELIGIBILITY_CHECK_TYPES, EligibilityCheckDecision, EligibilityCheckResult,
  EligibilityCheckType, EligibilityOutcome, EligibilityScoreFactor,
} from '../eligibility.types';

export const CHECK_WEIGHTS: Record<EligibilityCheckType, number> = {
  [EligibilityCheckType.MEMBERSHIP_ACTIVE]: 30,
  [EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE]: 25,
  [EligibilityCheckType.DEMOGRAPHIC_MATCH]: 20,
  [EligibilityCheckType.PROCEDURE_COVERED]: 25,
};

@Injectable()
export class EligibilityRules {
  evaluate(visit: Visit, payer: PayerResult): EligibilityCheckDecision[] {
    if (payer.status !== 'SUCCESS') {
      const reason = payer.errorMessage ?? 'Payer verification remains unresolved.';
      return ELIGIBILITY_CHECK_TYPES.map((type) => decision(type, EligibilityCheckResult.PENDING, 'payer_response_required', {}, reason));
    }
    if (payer.records.length !== 1) {
      return ELIGIBILITY_CHECK_TYPES.map((type) => decision(
        type, EligibilityCheckResult.AMBIGUOUS, 'single_member_record_required',
        { candidateCount: payer.records.length }, 'Multiple payer records require review.',
      ));
    }
    const record = payer.records[0];
    const membership = record.membershipActive === undefined || record.membershipActive === null
      ? EligibilityCheckResult.PENDING
      : record.membershipActive ? EligibilityCheckResult.PASS : EligibilityCheckResult.FAIL;
    const coverage = !record.coverageEffectiveFrom || !record.coverageEffectiveTo
      ? EligibilityCheckResult.PENDING
      : record.coverageEffectiveFrom <= visit.registeredOn && visit.registeredOn <= record.coverageEffectiveTo
        ? EligibilityCheckResult.PASS : EligibilityCheckResult.FAIL;
    const knownDemographics = record.dateOfBirth !== null && record.gender !== null;
    const namesMatch = visit.patient.fullName.trim().toLocaleLowerCase() === record.fullName.trim().toLocaleLowerCase();
    const demographics = !knownDemographics ? EligibilityCheckResult.PENDING
      : namesMatch && visit.patient.dateOfBirth === record.dateOfBirth && visit.patient.gender === record.gender
        ? EligibilityCheckResult.PASS : EligibilityCheckResult.FAIL;
    const procedure = !record.coveredServices || record.benefitDetails.covered === undefined
      ? EligibilityCheckResult.PENDING
      : record.coveredServices.includes(visit.requestedCptCode) && record.benefitDetails.covered !== false
        ? EligibilityCheckResult.PASS : EligibilityCheckResult.FAIL;
    return [
      decision(EligibilityCheckType.MEMBERSHIP_ACTIVE, membership, 'payer_membership_active', {}, membership === EligibilityCheckResult.FAIL ? 'Membership is inactive.' : null),
      decision(EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE, coverage, 'coverage_period_contains_service_date', {}, coverage === EligibilityCheckResult.FAIL ? 'Coverage is not valid on the service date.' : null),
      decision(EligibilityCheckType.DEMOGRAPHIC_MATCH, demographics, 'payer_demographics_exact_match', {}, demographics === EligibilityCheckResult.FAIL ? 'Payer demographics do not match.' : null),
      decision(EligibilityCheckType.PROCEDURE_COVERED, procedure, 'payer_service_benefit', {}, procedure === EligibilityCheckResult.FAIL ? 'The requested procedure is not covered.' : null),
    ];
  }

  outcome(checks: EligibilityCheckDecision[]): EligibilityOutcome {
    const results = new Set(checks.map((item) => item.result));
    if (results.has(EligibilityCheckResult.FAIL)) return EligibilityOutcome.NOT_ELIGIBLE;
    if (results.has(EligibilityCheckResult.AMBIGUOUS)) return EligibilityOutcome.AMBIGUOUS;
    if (results.has(EligibilityCheckResult.PENDING)) return EligibilityOutcome.PENDING;
    return EligibilityOutcome.ELIGIBLE;
  }

  score(checks: EligibilityCheckDecision[]): { score: number; factors: EligibilityScoreFactor[] } {
    const score = checks.filter((item) => item.result === EligibilityCheckResult.PASS)
      .reduce((total, item) => total + CHECK_WEIGHTS[item.type], 0);
    return { score, factors: checks.map((item) => ({ check: item.type, result: item.result, weight: CHECK_WEIGHTS[item.type] })) };
  }
}

function decision(
  type: EligibilityCheckType, result: EligibilityCheckResult, rule: string,
  evidence: Record<string, unknown>, failureReason: string | null,
): EligibilityCheckDecision {
  return { type, result, rule, evidence, failureReason };
}
