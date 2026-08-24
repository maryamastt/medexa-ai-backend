import type {EligibilityCheck, EligibilityCheckType, ReadinessScore} from "./eligibility.types.js";

export const READINESS_WEIGHTS: Readonly<Record<EligibilityCheckType, number>> = {
  MEMBERSHIP_ACTIVE: 30,
  COVERAGE_VALID_ON_SERVICE_DATE: 25,
  DEMOGRAPHIC_MATCH: 20,
  PROCEDURE_COVERED: 25,
};

export function calculateReadinessScore(checks: readonly EligibilityCheck[]): ReadinessScore {
  const factors = checks.map((item) => ({
    check: item.type,
    result: item.result,
    weight: READINESS_WEIGHTS[item.type],
  }));

  const score = checks.reduce(
    (total, item) => total + (item.result === "PASS" ? READINESS_WEIGHTS[item.type] : 0),
    0,
  );

  return {score, factors};
}
