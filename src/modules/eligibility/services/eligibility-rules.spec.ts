import { Coverage } from '../../encounters/entities/coverage.entity';
import { Patient } from '../../encounters/entities/patient.entity';
import { Visit } from '../../encounters/entities/visit.entity';
import { PayerResult } from '../adapters/payer-adapter';
import { canProceed, EligibilityCheckResult, EligibilityCheckType, EligibilityOutcome, VisitType } from '../eligibility.types';
import { CHECK_WEIGHTS, EligibilityRules } from './eligibility-rules';

describe('EligibilityRules', () => {
  const rules = new EligibilityRules();

  it('runs all four independent checks and deterministically produces ELIGIBLE', () => {
    const checks = rules.evaluate(visit(), payer());
    expect(checks.map((item) => item.type)).toEqual(Object.values(EligibilityCheckType));
    expect(checks.every((item) => item.result === EligibilityCheckResult.PASS)).toBe(true);
    expect(rules.outcome(checks)).toBe(EligibilityOutcome.ELIGIBLE);
    expect(rules.score(checks)).toEqual({
      score: 100,
      factors: checks.map((item) => ({ check: item.type, result: item.result, weight: CHECK_WEIGHTS[item.type] })),
    });
  });

  it.each([
    ['inactive membership', { membershipActive: false }, EligibilityCheckType.MEMBERSHIP_ACTIVE],
    ['expired coverage', { coverageEffectiveTo: '2026-08-23' }, EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE],
    ['demographic mismatch', { fullName: 'Someone Else' }, EligibilityCheckType.DEMOGRAPHIC_MATCH],
    ['procedure exclusion', { coveredServices: [] }, EligibilityCheckType.PROCEDURE_COVERED],
  ])('%s independently fails and reduces to NOT_ELIGIBLE', (_label, override, failedType) => {
    const result = payer();
    Object.assign(result.records[0], override);
    const checks = rules.evaluate(visit(), result);
    expect(checks.find((item) => item.type === failedType)?.result).toBe(EligibilityCheckResult.FAIL);
    expect(rules.outcome(checks)).toBe(EligibilityOutcome.NOT_ELIGIBLE);
  });

  it('unavailable payer data yields four PENDING checks and never a pass', () => {
    const checks = rules.evaluate(visit(), { records: [], status: 'TIMEOUT', referenceId: 'R', errorCode: 'PAYER_TIMEOUT', errorMessage: 'timeout' });
    expect(checks).toHaveLength(4);
    expect(new Set(checks.map((item) => item.result))).toEqual(new Set([EligibilityCheckResult.PENDING]));
    expect(rules.outcome(checks)).toBe(EligibilityOutcome.PENDING);
    expect(rules.score(checks).score).toBe(0);
  });

  it('missing required payer input is PENDING rather than an invented PASS', () => {
    const result = payer();
    result.records[0].coverageEffectiveFrom = null;
    result.records[0].gender = null;
    result.records[0].membershipActive = undefined;
    result.records[0].coveredServices = undefined;
    const checks = rules.evaluate(visit(), result);
    expect(checks.find((item) => item.type === EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE)?.result).toBe(EligibilityCheckResult.PENDING);
    expect(checks.find((item) => item.type === EligibilityCheckType.DEMOGRAPHIC_MATCH)?.result).toBe(EligibilityCheckResult.PENDING);
    expect(checks.find((item) => item.type === EligibilityCheckType.MEMBERSHIP_ACTIVE)?.result).toBe(EligibilityCheckResult.PENDING);
    expect(checks.find((item) => item.type === EligibilityCheckType.PROCEDURE_COVERED)?.result).toBe(EligibilityCheckResult.PENDING);
    expect(rules.outcome(checks)).toBe(EligibilityOutcome.PENDING);
  });

  it('multiple records yields AMBIGUOUS for every check without selecting one', () => {
    const result = payer();
    result.records.push({ ...result.records[0], policyNumber: 'ALT' });
    const checks = rules.evaluate(visit(), result);
    expect(new Set(checks.map((item) => item.result))).toEqual(new Set([EligibilityCheckResult.AMBIGUOUS]));
    expect(checks[0].evidence).toEqual({ candidateCount: 2 });
    expect(rules.outcome(checks)).toBe(EligibilityOutcome.AMBIGUOUS);
  });

  it('FAIL has precedence over ambiguity and pending', () => {
    expect(rules.outcome([
      decision(EligibilityCheckType.MEMBERSHIP_ACTIVE, EligibilityCheckResult.FAIL),
      decision(EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE, EligibilityCheckResult.AMBIGUOUS),
      decision(EligibilityCheckType.DEMOGRAPHIC_MATCH, EligibilityCheckResult.PENDING),
      decision(EligibilityCheckType.PROCEDURE_COVERED, EligibilityCheckResult.PASS),
    ])).toBe(EligibilityOutcome.NOT_ELIGIBLE);
  });

  it.each([
    [EligibilityOutcome.ELIGIBLE, true], [EligibilityOutcome.BYPASSED, true],
    [EligibilityOutcome.NOT_ELIGIBLE, false], [EligibilityOutcome.AMBIGUOUS, false],
    [EligibilityOutcome.PENDING, false],
  ])('canProceed(%s) is %s', (outcome, expected) => expect(canProceed(outcome)).toBe(expected));
});

function visit(): Visit {
  const patient = Object.assign(new Patient(), { fullName: 'Synthetic Patient', dateOfBirth: '1990-01-01', gender: 'Male' });
  const coverage = new Coverage();
  return Object.assign(new Visit(), {
    id: 'visit-1', tenantId: 'tenant-1', patientId: 'patient-1', patient,
    coverageId: 'coverage-1', coverage, registeredOn: '2026-08-24', requestedCptCode: '99213',
    visitType: VisitType.SCHEDULED,
  });
}

function payer(): PayerResult {
  return {
    status: 'SUCCESS', referenceId: 'PAYER-1', errorCode: null, errorMessage: null,
    records: [{
      fullName: 'Synthetic Patient', emiratesId: 'synthetic', dateOfBirth: '1990-01-01', gender: 'Male',
      payerId: 'payer-1', memberId: 'member-1', policyNumber: 'policy-1', networkId: 'Unknown',
      membershipActive: true, coverageEffectiveFrom: '2026-01-01', coverageEffectiveTo: '2026-12-31',
      coveredServices: ['99213'], benefitDetails: { covered: true },
    }],
  };
}

function decision(type: EligibilityCheckType, result: EligibilityCheckResult) {
  return { type, result, rule: 'rule', evidence: {}, failureReason: null };
}
