import { EligibilityCheckResult, EligibilityCheckType, EligibilityOutcome, NetworkStatus } from '../eligibility.types';
import { buildCoverageEligibilityRequest, buildCoverageEligibilityResponse, validateEligibilityFhir } from './eligibility-fhir';

describe('Eligibility FHIR projection', () => {
  it('builds and validates a CoverageEligibilityRequest without Claim identifiers', () => {
    const request = buildCoverageEligibilityRequest({
      patientFhirId: 'patient-1', coverageFhirId: 'coverage-1', visitId: 'visit-1',
      department: 'Radiology', serviceDate: '2026-08-24', facilityId: 'FAC-1',
      items: [{ code: '72148', display: 'MRI lumbar spine' }], fhirId: 'request-1',
    });
    expect(request).toMatchObject({
      resourceType: 'CoverageEligibilityRequest', id: 'request-1', servicedDate: '2026-08-24',
      patient: { reference: 'Patient/patient-1' },
    });
    expect(JSON.stringify(request)).not.toContain('claim');
    expect(validateEligibilityFhir(request)).toEqual([]);
  });

  it.each([
    [EligibilityOutcome.ELIGIBLE, 'complete'], [EligibilityOutcome.NOT_ELIGIBLE, 'complete'],
    [EligibilityOutcome.AMBIGUOUS, 'partial'], [EligibilityOutcome.PENDING, 'queued'],
    [EligibilityOutcome.BYPASSED, 'complete'],
  ])('maps %s to FHIR outcome %s while preserving Medexa disposition', (outcome, fhirOutcome) => {
    const response = buildCoverageEligibilityResponse({
      requestFhirId: 'request-1', visitId: 'visit-1', department: 'Radiology', outcome,
      patientFhirId: 'patient-1', coverageFhirId: 'coverage-1', networkStatus: NetworkStatus.UNKNOWN,
      authRequired: null, referralRequired: null, effectiveFrom: null, effectiveTo: null,
      deductibleAed: null, deductibleRemainingAed: null,
      checks: [{ type: EligibilityCheckType.MEMBERSHIP_ACTIVE, result: EligibilityCheckResult.PASS, rule: 'rule', evidence: {}, failureReason: null }],
      benefits: [{ category: 'Radiology', covered: true, copayAed: '50.00', remainingAed: null }],
      verificationMethod: 'mock:deterministic', fhirId: `response-${outcome}`,
    });
    expect(response.outcome).toBe(fhirOutcome);
    expect(response.disposition).toBe(outcome);
    expect(validateEligibilityFhir(response)).toEqual([]);
  });

  it('rejects malformed canonical resources', () => {
    expect(validateEligibilityFhir({})).toEqual(expect.arrayContaining(['resourceType', 'id', 'purpose', 'resourceType.unsupported']));
  });
});
