import { AuthRequirement, RuleLayerOutcome } from '../../rules/constants/rule-enums';
import { buildClinicalFacts } from './clinical-facts.builder';
import { mergeAssessment } from './merge-assessment';
import { computeApprovalLikelihood } from './readiness-score';
import { evaluateReleaseGate } from './release-gate';
import { ReleaseState } from '../constants/preauth-enums';

describe('preauth domain — clinical facts', () => {
  it('builds MN facts with dotted clinical bag', () => {
    const facts = buildClinicalFacts({
      procedureCode: '29881',
      payer: 'Daman',
      encounterClass: 'Outpatient',
      noteStructured: {
        immediate_surgery_justified: true,
        conservative_care_weeks: 2,
        clinical: { meniscus_tear_documented: true },
      },
    });
    expect(facts.procedure_code).toBe('29881');
    expect(facts.immediate_surgery_justified).toBe(true);
    expect((facts.clinical as Record<string, unknown>).meniscus_tear_documented).toBe(
      true,
    );
  });
});

describe('preauth domain — mergeAssessment', () => {
  it('returns RULE_NOT_AVAILABLE when no policy', () => {
    const r = mergeAssessment({
      policy: { found: false, requirement: AuthRequirement.UNABLE_TO_DETERMINE, requiredDocs: [] },
      layerSummaries: [],
      missingDocCount: 0,
    });
    expect(r.decisionCode).toBe('RULE_NOT_AVAILABLE');
    expect(r.needsEscalation).toBe(true);
  });

  it('policy wins over eligibility discrepancy', () => {
    const r = mergeAssessment({
      policy: {
        found: true,
        requirement: AuthRequirement.REQUIRED,
        requiredDocs: [],
      },
      layerSummaries: [{ layer: 'MedexaBusiness', outcome: RuleLayerOutcome.PASS, ruleCount: 1 }],
      missingDocCount: 0,
      eligibilityAuthRequired: false,
    });
    expect(r.discrepancyLogged).toBe(true);
    expect(r.requirement).toBe(AuthRequirement.REQUIRED);
    expect(r.decisionCode).toBe('READY_FOR_HUMAN_REVIEW');
  });

  it('blocks on missing documents', () => {
    const r = mergeAssessment({
      policy: {
        found: true,
        requirement: AuthRequirement.REQUIRED,
        requiredDocs: ['MRI report'],
      },
      layerSummaries: [{ layer: 'MedexaBusiness', outcome: RuleLayerOutcome.PASS, ruleCount: 1 }],
      missingDocCount: 1,
    });
    expect(r.decisionCode).toBe('BLOCKED_MISSING_INFORMATION');
    expect(r.submissionStatus).toBe('NotReady');
  });

  it('escalates on layer conflict', () => {
    const r = mergeAssessment({
      policy: {
        found: true,
        requirement: AuthRequirement.REQUIRED,
        requiredDocs: [],
      },
      layerSummaries: [
        {
          layer: 'MedexaBusiness',
          outcome: RuleLayerOutcome.FAIL,
          ruleCount: 2,
          needsEscalation: true,
        },
      ],
      missingDocCount: 0,
    });
    expect(r.decisionCode).toBe('CONFLICTING_INFORMATION');
    expect(r.needsEscalation).toBe(true);
  });
});

describe('preauth domain — readiness score', () => {
  it('scores explainable factors 0–100', () => {
    const r = computeApprovalLikelihood({
      policyFound: true,
      overallOutcome: 'Pass',
      layerPassCount: 3,
      layerTotal: 3,
      missingDocCount: 0,
      requiredDocCount: 2,
      needsEscalation: false,
      hasNarrative: false,
    });
    expect(r.approvalLikelihood).toBeGreaterThanOrEqual(80);
    expect(r.topFactors.length).toBeGreaterThan(0);
  });
});

describe('preauth domain — release gate', () => {
  it('blocks Required release without auth number', () => {
    const r = evaluateReleaseGate({
      authRequirement: AuthRequirement.REQUIRED,
      authorizationNumber: null,
      requestedReleaseState: ReleaseState.RELEASED,
    });
    expect(r.allowed).toBe(false);
    expect(r.releaseState).toBe(ReleaseState.BLOCKED);
  });

  it('allows release when auth number present', () => {
    const r = evaluateReleaseGate({
      authRequirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-1',
      requestedReleaseState: ReleaseState.RELEASED,
      payerDecision: 'Approved',
    });
    expect(r.allowed).toBe(true);
    expect(r.releaseState).toBe(ReleaseState.RELEASED);
  });
});
