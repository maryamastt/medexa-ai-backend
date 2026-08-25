/**
 * WP-168: carry the Visit's department-scoped Eligibility check onto Case/Claim.
 * Does not re-run Eligibility. Case creation happens after check-in verification.
 *
 * Visit.eligibilityReference is the EligibilityCheck.id for new runs. Historical
 * Visits may still store payer/FHIR strings — those are not check ids.
 */

export interface VisitEligibilityHandoffSource {
  id: string;
  department: string;
  eligibilityReference: string | null;
  eligibilityState: string;
}

export interface EligibilityCheckHandoffSource {
  id: string;
  visitId: string;
  department: string;
  outcome: string;
  caseId: string | null;
}

export interface CaseEligibilityHandoff {
  /** Canonical EligibilityCheck.id stored on Case.eligibilityReference */
  eligibilityReference: string;
  visitId: string;
  department: string;
  outcome: string;
  eligibilityCheckId: string;
}

const ELIGIBILITY_CHECK_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** True when the Visit reference is an EligibilityCheck UUID (post WP-168). */
export function isEligibilityCheckIdReference(value: string | null | undefined): boolean {
  return Boolean(value && ELIGIBILITY_CHECK_ID_PATTERN.test(value.trim()));
}

/**
 * Prefer a Visit-stored EligibilityCheck.id. Legacy payer/FHIR strings are ignored
 * in favour of the current check id so consumers never treat them as check ids.
 */
export function resolveVisitEligibilityReference(
  visit: Pick<VisitEligibilityHandoffSource, 'eligibilityReference'>,
  currentCheckId: string | null | undefined,
): string {
  const fromVisit = visit.eligibilityReference?.trim() ?? '';
  if (isEligibilityCheckIdReference(fromVisit)) return fromVisit;
  const fallback = currentCheckId?.trim() ?? '';
  if (fallback) return fallback;
  return fromVisit;
}

/**
 * Build the Case/Claim proof payload from a specific Visit + its check.
 * Rejects cross-visit or cross-department mismatch so Orthopaedics E1 cannot
 * attach to a Physiotherapy Visit/Case.
 */
export function buildCaseEligibilityHandoff(
  visit: VisitEligibilityHandoffSource,
  check: EligibilityCheckHandoffSource,
): CaseEligibilityHandoff {
  if (check.visitId !== visit.id) {
    throw new Error('ELIGIBILITY_VISIT_MISMATCH');
  }
  if (normalizeDepartment(check.department) !== normalizeDepartment(visit.department)) {
    throw new Error('ELIGIBILITY_DEPARTMENT_MISMATCH');
  }
  const resolved = resolveVisitEligibilityReference(visit, check.id);
  if (
    isEligibilityCheckIdReference(visit.eligibilityReference)
    && visit.eligibilityReference
    && visit.eligibilityReference !== check.id
  ) {
    throw new Error('ELIGIBILITY_REFERENCE_MISMATCH');
  }
  if (resolved && isEligibilityCheckIdReference(resolved) && resolved !== check.id) {
    throw new Error('ELIGIBILITY_REFERENCE_MISMATCH');
  }
  return {
    eligibilityReference: check.id,
    visitId: visit.id,
    department: visit.department,
    outcome: check.outcome,
    eligibilityCheckId: check.id,
  };
}

function normalizeDepartment(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}
