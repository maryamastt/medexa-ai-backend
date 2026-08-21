import {describe, expect, it} from "vitest";
import {calculateReadinessScore, READINESS_WEIGHTS} from "../src/domain/readiness-score.js";
import type {EligibilityCheck} from "../src/domain/eligibility.types.js";

function check(type: EligibilityCheck["type"], result: EligibilityCheck["result"]): EligibilityCheck {
  return {type, result, rule: "", evidence: {}, failureReason: ""};
}

describe("readiness score parity", () => {
  it("weights sum to 100", () => {
    expect(Object.values(READINESS_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("only PASS earns weight", () => {
    const result = calculateReadinessScore([
      check("MEMBERSHIP_ACTIVE", "PASS"),
      check("COVERAGE_VALID_ON_SERVICE_DATE", "FAIL"),
      check("DEMOGRAPHIC_MATCH", "AMBIGUOUS"),
      check("PROCEDURE_COVERED", "PENDING"),
    ]);
    expect(result.score).toBe(30);
  });
});
