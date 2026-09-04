import { computeClaimsReadinessScore } from './coding-readiness';
import {
  DiagnosisSuggestion,
  ServiceLineSuggestion,
} from './coding-suggestion.types';

describe('coding-readiness (WP-30)', () => {
  const diagnosis = (overrides: Partial<DiagnosisSuggestion>): DiagnosisSuggestion => ({
    code: 'J02.9',
    codingSystem: 'ICD10CM',
    description: 'Pharyngitis',
    type: 'PRINCIPAL',
    confidence: 0.9,
    rationale: 'test',
    dictionaryValidated: true,
    ...overrides,
  });

  const line = (overrides: Partial<ServiceLineSuggestion>): ServiceLineSuggestion => ({
    code: '99213',
    codingSystem: 'CPT',
    description: 'Office visit',
    quantity: 1,
    confidence: 0.85,
    rationale: 'test',
    dictionaryValidated: true,
    ...overrides,
  });

  it('returns 0 when no suggestions', () => {
    expect(
      computeClaimsReadinessScore({
        diagnoses: [],
        serviceLines: [],
        soapAttested: true,
      }),
    ).toBe(0);
  });

  it('scores higher when SOAP is attested', () => {
    const attested = computeClaimsReadinessScore({
      diagnoses: [diagnosis({})],
      serviceLines: [line({})],
      soapAttested: true,
    });
    const draft = computeClaimsReadinessScore({
      diagnoses: [diagnosis({})],
      serviceLines: [line({})],
      soapAttested: false,
    });
    expect(attested).toBeGreaterThan(draft);
  });

  it('penalizes unmapped codes and low confidence', () => {
    const weak = computeClaimsReadinessScore({
      diagnoses: [diagnosis({ dictionaryValidated: false, confidence: 0.5 })],
      serviceLines: [],
      soapAttested: true,
    });
    const strong = computeClaimsReadinessScore({
      diagnoses: [diagnosis({ dictionaryValidated: true, confidence: 0.95 })],
      serviceLines: [],
      soapAttested: true,
    });
    expect(weak).toBeLessThan(strong);
  });
});
