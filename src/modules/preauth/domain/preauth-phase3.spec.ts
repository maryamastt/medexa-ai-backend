import {
  canDraftNecessityNarrative,
  parseNecessityNarrativeJson,
  formatNecessityNarrative,
} from './narrative-gate';
import {
  canSubmitPacket,
  canTransitionPayerDecision,
  canTransitionSubmission,
} from './submission-state';
import { PayerDecision, SubmissionStatus } from '../constants/preauth-enums';

describe('narrative-gate', () => {
  /*
    Contract change (H16): a case with missing documents no longer refuses to
    draft — the narrative is what tells the reviewer *which* documents are
    missing. What it must not do is become submittable. The old assertion
    (`allowed === false`) was written against the pre-H16 gate.
  */
  it('drafts an explanatory, non-submittable narrative when docs are missing', () => {
    const r = canDraftNecessityNarrative({
      decisionCode: 'READY_FOR_HUMAN_REVIEW',
      reviewStatus: 'Ready',
      submissionStatus: 'Ready',
      missingDocCount: 2,
      needsEscalation: false,
    });
    expect(r.allowed).toBe(true);
    expect(r.purpose).toBe('EXPLANATION');
    expect(r.submittable).toBe(false);
  });

  it('refuses to draft at all while the case is escalated', () => {
    // No prose over an unresolved cross-layer conflict — it would anchor the
    // reviewer whose job is to resolve it.
    const r = canDraftNecessityNarrative({
      decisionCode: 'CONFLICTING_INFORMATION',
      reviewStatus: 'Escalated',
      submissionStatus: 'NotReady',
      missingDocCount: 0,
      needsEscalation: true,
    });
    expect(r.allowed).toBe(false);
    expect(r.submittable).toBe(false);
  });

  it('marks a blocked case explanatory rather than submittable', () => {
    const r = canDraftNecessityNarrative({
      decisionCode: 'BLOCKED_RULE_VIOLATION',
      reviewStatus: 'Pending',
      submissionStatus: 'NotReady',
      missingDocCount: 0,
      needsEscalation: false,
    });
    expect(r.allowed).toBe(true);
    expect(r.submittable).toBe(false);
  });

  it('allows narrative when ready', () => {
    const r = canDraftNecessityNarrative({
      decisionCode: 'READY_FOR_HUMAN_REVIEW',
      reviewStatus: 'Ready',
      submissionStatus: 'Ready',
      missingDocCount: 0,
      needsEscalation: false,
    });
    expect(r.allowed).toBe(true);
    expect(r.purpose).toBe('SUBMISSION');
    expect(r.submittable).toBe(true);
  });

  it('parses and formats structured narrative JSON', () => {
    const parsed = parseNecessityNarrativeJson(
      'Here you go:\n{"indication":"MRI for tear","priorTreatment":"PT 6w","clinicalJustification":"Failed conservative care","supportingEvidence":["MRI report"]}',
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const text = formatNecessityNarrative(parsed.sections);
      expect(text).toContain('## Indication');
      expect(text).toContain('MRI for tear');
    }
  });
});

describe('submission-state', () => {
  it('requires HITL for submit', () => {
    expect(
      canSubmitPacket({
        submissionStatus: SubmissionStatus.READY,
        reviewStatus: 'Ready',
        missingDocCount: 0,
        hasPreauthReview: false,
      }).ok,
    ).toBe(false);
  });

  it('allows Ready → Submitted', () => {
    expect(
      canTransitionSubmission(SubmissionStatus.READY, SubmissionStatus.SUBMITTED).ok,
    ).toBe(true);
  });

  it('blocks Denied → Approved', () => {
    expect(
      canTransitionPayerDecision(PayerDecision.DENIED, PayerDecision.APPROVED).ok,
    ).toBe(false);
  });

  it('allows Pending → Approved', () => {
    expect(
      canTransitionPayerDecision(PayerDecision.PENDING, PayerDecision.APPROVED).ok,
    ).toBe(true);
  });
});
