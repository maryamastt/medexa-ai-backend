import {describe, expect, it} from "vitest";
import {EligibilityEngine} from "../src/domain/eligibility-engine.js";
import type {
  EligibilityCheck,
  PayerEligibilityRecord,
  PayerEligibilityResult,
  VisitEligibilityContext,
} from "../src/domain/eligibility.types.js";

const visit: VisitEligibilityContext = {
  registeredOn: "2026-08-20",
  requestedCptCode: "99213",
  patient: {fullName: "Synthetic Eligibility Patient", dateOfBirth: "1991-01-01", gender: "Male"},
};

const record: PayerEligibilityRecord = {
  membershipActive: true,
  coverageEffectiveFrom: "2026-01-01",
  coverageEffectiveTo: "2026-12-31",
  fullName: "Synthetic Eligibility Patient",
  dateOfBirth: "1991-01-01",
  gender: "Male",
  coveredServices: ["99213"],
  benefitDetails: {covered: true},
};

function payer(overrides: Partial<PayerEligibilityResult> = {}): PayerEligibilityResult {
  return {status: "SUCCESS", records: [record], referenceId: "REF-1", ...overrides};
}

function oneRecord(overrides: Partial<PayerEligibilityRecord>): PayerEligibilityResult {
  return payer({records: [{...record, ...overrides}]});
}

describe("EligibilityEngine parity with Django", () => {
  it("all pass -> ELIGIBLE / 100", () => {
    const evaluated = EligibilityEngine.evaluate(visit, payer());
    expect(evaluated.outcome).toBe("ELIGIBLE");
    expect(evaluated.readiness.score).toBe(100);
    expect(evaluated.checks.map((x) => x.result)).toEqual(["PASS", "PASS", "PASS", "PASS"]);
  });

  it("membership fail -> NOT_ELIGIBLE", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({membershipActive: false}));
    expect(evaluated.outcome).toBe("NOT_ELIGIBLE");
    expect(evaluated.readiness.score).toBe(70);
    expect(evaluated.checks[0]?.failureReason).toBe("Membership is inactive.");
  });

  it("coverage date fail -> NOT_ELIGIBLE", () => {
    const evaluated = EligibilityEngine.evaluate(
      visit,
      oneRecord({coverageEffectiveFrom: "2025-01-01", coverageEffectiveTo: "2025-12-31"}),
    );
    expect(evaluated.outcome).toBe("NOT_ELIGIBLE");
    expect(evaluated.checks[1]?.result).toBe("FAIL");
    expect(evaluated.readiness.score).toBe(75);
  });

  it("missing coverage boundary -> AMBIGUOUS", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({coverageEffectiveFrom: null}));
    expect(evaluated.outcome).toBe("AMBIGUOUS");
    expect(evaluated.checks[1]?.result).toBe("AMBIGUOUS");
  });

  it("known demographic mismatch -> NOT_ELIGIBLE", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({dateOfBirth: "1992-01-01"}));
    expect(evaluated.outcome).toBe("NOT_ELIGIBLE");
    expect(evaluated.checks[2]?.result).toBe("FAIL");
  });

  it("missing payer DOB/gender -> AMBIGUOUS", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({dateOfBirth: null, gender: null}));
    expect(evaluated.outcome).toBe("AMBIGUOUS");
    expect(evaluated.checks[2]?.result).toBe("AMBIGUOUS");
  });

  it("procedure uncovered -> NOT_ELIGIBLE", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({coveredServices: ["99214"]}));
    expect(evaluated.outcome).toBe("NOT_ELIGIBLE");
    expect(evaluated.checks[3]?.result).toBe("FAIL");
  });

  it("missing benefit covered key defaults true like Python", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({benefitDetails: {}}));
    expect(evaluated.checks[3]?.result).toBe("PASS");
  });

  it("present covered=null is falsy, not missing-key default", () => {
    const evaluated = EligibilityEngine.evaluate(visit, oneRecord({benefitDetails: {covered: null}}));
    expect(evaluated.checks[3]?.result).toBe("FAIL");
  });

  it("unresolved payer -> all PENDING", () => {
    const evaluated = EligibilityEngine.evaluate(
      visit,
      payer({status: "TIMEOUT", records: [], errorMessage: "Gateway timeout.", errorCode: "PAYER_TIMEOUT"}),
    );
    expect(evaluated.outcome).toBe("PENDING");
    expect(evaluated.checks.every((x) => x.result === "PENDING")).toBe(true);
    expect(evaluated.readiness.score).toBe(0);
  });

  it("zero or multiple successful records -> all AMBIGUOUS", () => {
    const zero = EligibilityEngine.evaluate(visit, payer({records: []}));
    expect(zero.outcome).toBe("AMBIGUOUS");
    expect(zero.checks[0]?.evidence).toEqual({candidateCount: 0});

    const multiple = EligibilityEngine.evaluate(visit, payer({records: [record, {...record, fullName: "Candidate 2"}]}));
    expect(multiple.outcome).toBe("AMBIGUOUS");
    expect(multiple.checks[0]?.evidence).toEqual({candidateCount: 2});
  });

  it("FAIL precedence > AMBIGUOUS > PENDING", () => {
    const checks: EligibilityCheck[] = [
      {type: "MEMBERSHIP_ACTIVE", result: "PENDING", rule: "", evidence: {}, failureReason: ""},
      {type: "COVERAGE_VALID_ON_SERVICE_DATE", result: "AMBIGUOUS", rule: "", evidence: {}, failureReason: ""},
      {type: "DEMOGRAPHIC_MATCH", result: "FAIL", rule: "", evidence: {}, failureReason: ""},
      {type: "PROCEDURE_COVERED", result: "PASS", rule: "", evidence: {}, failureReason: ""},
    ];
    expect(EligibilityEngine.resolveOutcome(checks)).toBe("NOT_ELIGIBLE");
  });

  it("AMBIGUOUS precedence > PENDING when no FAIL", () => {
    const checks: EligibilityCheck[] = [
      {type: "MEMBERSHIP_ACTIVE", result: "PENDING", rule: "", evidence: {}, failureReason: ""},
      {type: "COVERAGE_VALID_ON_SERVICE_DATE", result: "AMBIGUOUS", rule: "", evidence: {}, failureReason: ""},
      {type: "DEMOGRAPHIC_MATCH", result: "PASS", rule: "", evidence: {}, failureReason: ""},
      {type: "PROCEDURE_COVERED", result: "PASS", rule: "", evidence: {}, failureReason: ""},
    ];
    expect(EligibilityEngine.resolveOutcome(checks)).toBe("AMBIGUOUS");
  });
});
