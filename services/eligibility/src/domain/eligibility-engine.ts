import {
  ELIGIBILITY_CHECK_TYPES,
  type EligibilityCheck,
  type EligibilityEvaluation,
  type EligibilityOutcome,
  type PayerEligibilityResult,
  type VisitEligibilityContext,
} from "./eligibility.types.js";
import {calculateReadinessScore} from "./readiness-score.js";

function result(
  type: EligibilityCheck["type"],
  checkResult: EligibilityCheck["result"],
  rule: string,
  evidence: Record<string, unknown> = {},
  failureReason = "",
): EligibilityCheck {
  return {type, result: checkResult, rule, evidence, failureReason};
}

function caseFoldForComparison(value: string): string {
  return value
    .trim()
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replaceAll("ß", "ss")
    .replaceAll("ς", "σ");
}

function isDateWithinInclusiveRange(serviceDate: string, from: string, to: string): boolean {
  return from <= serviceDate && serviceDate <= to;
}

function hasOwn(obj: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export class EligibilityEngine {
  static runChecks(visit: VisitEligibilityContext, payer: PayerEligibilityResult): EligibilityCheck[] {
    if (payer.status !== "SUCCESS") {
      const reason = payer.errorMessage || "Payer verification remains unresolved.";
      return ELIGIBILITY_CHECK_TYPES.map((name) =>
        result(name, "PENDING", "payer_response_required", {}, reason),
      );
    }

    if (payer.records.length !== 1) {
      return ELIGIBILITY_CHECK_TYPES.map((name) =>
        result(
          name,
          "AMBIGUOUS",
          "single_member_record_required",
          {candidateCount: payer.records.length},
          "Multiple payer records require review.",
        ),
      );
    }

    const record = payer.records[0];
    if (!record) throw new Error("Invariant violation: expected one payer record.");

    const membership = record.membershipActive ? "PASS" : "FAIL";

    const coverage =
      record.coverageEffectiveFrom === null || record.coverageEffectiveTo === null
        ? "AMBIGUOUS"
        : isDateWithinInclusiveRange(
              visit.registeredOn,
              record.coverageEffectiveFrom,
              record.coverageEffectiveTo,
            )
          ? "PASS"
          : "FAIL";

    const patient = visit.patient;
    const namesMatch =
      caseFoldForComparison(patient.fullName || "") === caseFoldForComparison(record.fullName);
    const demographicsKnown = record.dateOfBirth !== null && record.gender !== null;
    const demographics = demographicsKnown
      ? namesMatch && patient.dateOfBirth === record.dateOfBirth && patient.gender === record.gender
        ? "PASS"
        : "FAIL"
      : "AMBIGUOUS";

    // Mirrors Python benefit_details.get("covered", True): missing key => true,
    // but present false/null/0/empty string remains falsy.
    const coveredFlag = hasOwn(record.benefitDetails, "covered")
      ? Boolean(record.benefitDetails.covered)
      : true;

    const procedure =
      record.coveredServices.includes(visit.requestedCptCode) && coveredFlag ? "PASS" : "FAIL";

    return [
      result(
        "MEMBERSHIP_ACTIVE",
        membership,
        "payer_membership_active",
        {},
        membership === "FAIL" ? "Membership is inactive." : "",
      ),
      result(
        "COVERAGE_VALID_ON_SERVICE_DATE",
        coverage,
        "coverage_period_contains_service_date",
        {},
        coverage === "FAIL" ? "Coverage is not valid on the service date." : "",
      ),
      result(
        "DEMOGRAPHIC_MATCH",
        demographics,
        "payer_demographics_exact_match",
        {},
        demographics === "FAIL" ? "Payer demographics do not match." : "",
      ),
      result(
        "PROCEDURE_COVERED",
        procedure,
        "payer_service_benefit",
        {},
        procedure === "FAIL" ? "The requested procedure is not covered." : "",
      ),
    ];
  }

  static resolveOutcome(
    checks: readonly EligibilityCheck[],
  ): Exclude<EligibilityOutcome, "BYPASSED"> {
    const results = new Set(checks.map((item) => item.result));
    if (results.has("FAIL")) return "NOT_ELIGIBLE";
    if (results.has("AMBIGUOUS")) return "AMBIGUOUS";
    if (results.has("PENDING")) return "PENDING";
    return "ELIGIBLE";
  }

  static evaluate(
    visit: VisitEligibilityContext,
    payer: PayerEligibilityResult,
  ): EligibilityEvaluation {
    const checks = this.runChecks(visit, payer);
    return {
      checks,
      outcome: this.resolveOutcome(checks),
      readiness: calculateReadinessScore(checks),
    };
  }
}
