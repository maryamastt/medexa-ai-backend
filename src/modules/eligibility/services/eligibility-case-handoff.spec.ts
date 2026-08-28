import {
  buildCaseEligibilityHandoff,
  isEligibilityCheckIdReference,
  resolveVisitEligibilityReference,
} from './eligibility-case-handoff';

describe('WP-168 Case/Claim eligibility handoff', () => {
  const orthoVisit = {
    id: 'visit-ortho',
    department: 'Orthopaedics',
    eligibilityReference: '11111111-1111-4111-8111-111111111111',
    eligibilityState: 'ELIGIBLE',
  };
  const physioVisit = {
    id: 'visit-physio',
    department: 'Physiotherapy',
    eligibilityReference: '22222222-2222-4222-8222-222222222222',
    eligibilityState: 'ELIGIBLE',
  };
  const e1 = {
    id: '11111111-1111-4111-8111-111111111111',
    visitId: 'visit-ortho',
    department: 'Orthopaedics',
    outcome: 'ELIGIBLE',
    caseId: null,
  };
  const e2 = {
    id: '22222222-2222-4222-8222-222222222222',
    visitId: 'visit-physio',
    department: 'Physiotherapy',
    outcome: 'ELIGIBLE',
    caseId: null,
  };

  it('resolves Visit.eligibilityReference as the canonical check id', () => {
    expect(resolveVisitEligibilityReference(orthoVisit, 'ignored')).toBe(e1.id);
    expect(resolveVisitEligibilityReference({ eligibilityReference: null }, e2.id)).toBe(e2.id);
  });

  it('treats legacy payer/FHIR Visit references as non-authoritative', () => {
    expect(isEligibilityCheckIdReference('MOCK-PAYER-REF')).toBe(false);
    expect(isEligibilityCheckIdReference('CoverageEligibilityResponse/abc')).toBe(false);
    expect(isEligibilityCheckIdReference(e2.id)).toBe(true);
    expect(resolveVisitEligibilityReference(
      { eligibilityReference: 'MOCK-PAYER-REF' },
      e2.id,
    )).toBe(e2.id);
  });

  it('carries Physiotherapy E2 onto a Case from the Physiotherapy Visit — not Orthopaedics E1', () => {
    const handoff = buildCaseEligibilityHandoff(physioVisit, e2);
    expect(handoff.eligibilityCheckId).toBe(e2.id);
    expect(handoff.eligibilityReference).toBe(e2.id);
    expect(handoff.department).toBe('Physiotherapy');
    expect(handoff.visitId).toBe('visit-physio');
    expect(handoff.eligibilityReference).not.toBe(e1.id);
  });

  it('allows handoff when Visit still has a legacy payer string and the current check is E2', () => {
    const handoff = buildCaseEligibilityHandoff({
      ...physioVisit,
      eligibilityReference: 'MOCK-PAYER-REF',
    }, e2);
    expect(handoff.eligibilityReference).toBe(e2.id);
  });

  it('rejects attaching Orthopaedics eligibility to a Physiotherapy Visit', () => {
    expect(() => buildCaseEligibilityHandoff(physioVisit, e1)).toThrow('ELIGIBILITY_VISIT_MISMATCH');
  });

  it('rejects department mismatch even when visit ids are forced equal', () => {
    expect(() => buildCaseEligibilityHandoff(physioVisit, {
      ...e2,
      department: 'Orthopaedics',
    })).toThrow('ELIGIBILITY_DEPARTMENT_MISMATCH');
  });

  it('rejects a Visit reference that points at a different check than the supplied one', () => {
    expect(() => buildCaseEligibilityHandoff({
      ...physioVisit,
      eligibilityReference: e1.id,
    }, e2)).toThrow('ELIGIBILITY_REFERENCE_MISMATCH');
  });
});
