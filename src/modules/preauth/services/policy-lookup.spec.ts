import { Test, TestingModule } from '@nestjs/testing';
import { PolicyLookupService } from './policy-lookup.service';

/**
 * `evaluatePolicyCondition` — expression evaluation only.
 *
 * Retitled: this suite was called "WP-62 Conformance Cases", but WP-62 is the
 * requirement-determination contract (lookup precedence, the five-value
 * vocabulary, verbatim Conditional clauses), and none of the cases below touch
 * it — every one calls `evaluatePolicyCondition`. The name meant a reader
 * checking whether WP-62 was covered would conclude yes. That contract now
 * lives in `policy-lookup.conformance.spec.ts`; this file keeps the cases it
 * actually has, which are worth having: a condition that throws is mapped to
 * `{ ok: false, failed: true }`, so a malformed expression *blocks* rather than
 * being skipped, and the `eval('true')` case pins that the evaluator is not an
 * interpreter for arbitrary code.
 */
describe('evaluatePolicyCondition — clinical fact expressions', () => {
  let service: PolicyLookupService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [PolicyLookupService],
    }).compile();

    service = module.get<PolicyLookupService>(PolicyLookupService);
  });

  it('Case 1: Should pass when clinical fact meets age requirement', () => {
    const result = service.evaluatePolicyCondition('patient.age >= 18', {
      patient: { age: 25 },
    });
    expect(result).toEqual({ ok: true, failed: false, skipped: false });
  });

  it('Case 2: Should fail when clinical fact does not meet age requirement', () => {
    const result = service.evaluatePolicyCondition('patient.age >= 18', {
      patient: { age: 16 },
    });
    expect(result).toEqual({ ok: false, failed: true, skipped: false });
  });

  it('Case 3: Should pass when diagnosis is in allowlist (in operator)', () => {
    const result = service.evaluatePolicyCondition("diagnosis in ['E11.9', 'I10']", {
      diagnosis: 'E11.9',
    });
    expect(result).toEqual({ ok: true, failed: false, skipped: false });
  });

  it('Case 4: Should pass complex clinical condition (or/and)', () => {
    const condition = 'vitals.bmi >= 35 or (vitals.bmi >= 30 and comorbidities.diabetes == true)';
    const result = service.evaluatePolicyCondition(condition, {
      vitals: { bmi: 32 },
      comorbidities: { diabetes: true },
    });
    expect(result).toEqual({ ok: true, failed: false, skipped: false });
  });

  it('Case 5: Should fail complex clinical condition when sub-conditions fail', () => {
    const condition = 'vitals.bmi >= 35 or (vitals.bmi >= 30 and comorbidities.diabetes == true)';
    const result = service.evaluatePolicyCondition(condition, {
      vitals: { bmi: 32 },
      comorbidities: { diabetes: false }, // Failed
    });
    expect(result).toEqual({ ok: false, failed: true, skipped: false });
  });

  it('Case 6: Should skip when policy condition is empty (no specific criteria)', () => {
    const result = service.evaluatePolicyCondition('', {
      patient: { age: 25 },
    });
    expect(result).toEqual({ ok: true, failed: false, skipped: true });
  });

  it('Case 7: Should fail gracefully when referenced fact is missing from context', () => {
    const result = service.evaluatePolicyCondition('lab_results.hba1c > 7.0', {
      // lab_results not provided
    });
    expect(result).toEqual({ ok: false, failed: true, skipped: false });
  });

  it('Case 8: Should pass negative clinical match (not in operator)', () => {
    const result = service.evaluatePolicyCondition("procedure not in ['EXPERIMENTAL']", {
      procedure: 'STANDARD_CARE',
    });
    expect(result).toEqual({ ok: true, failed: false, skipped: false });
  });

  it('Case 9: Should fail and reject malicious injection attempts in policy text', () => {
    // Attackers/LLM hallucinations attempting to execute code
    const result = service.evaluatePolicyCondition("eval('true')", {});
    expect(result).toEqual({ ok: false, failed: true, skipped: false });
  });
});
