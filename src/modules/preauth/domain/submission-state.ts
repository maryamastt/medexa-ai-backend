import {
  PayerDecision,
  SubmissionStatus,
} from '../constants/preauth-enums';

/**
 * Explicit state machine for submission + payer decision transitions.
 * Prevents illegal jumps (e.g. Denied → Submitted).
 */

const SUBMISSION_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  [SubmissionStatus.NOT_READY]: new Set([SubmissionStatus.READY]),
  [SubmissionStatus.READY]: new Set([
    SubmissionStatus.SUBMITTED,
    SubmissionStatus.NOT_READY,
  ]),
  [SubmissionStatus.SUBMITTED]: new Set([
    SubmissionStatus.ACKNOWLEDGED,
    SubmissionStatus.REJECTED_TECHNICAL,
    SubmissionStatus.MORE_INFO,
  ]),
  [SubmissionStatus.ACKNOWLEDGED]: new Set([SubmissionStatus.MORE_INFO]),
  [SubmissionStatus.REJECTED_TECHNICAL]: new Set([
    SubmissionStatus.READY,
    SubmissionStatus.SUBMITTED,
  ]),
  [SubmissionStatus.MORE_INFO]: new Set([
    SubmissionStatus.READY,
    SubmissionStatus.SUBMITTED,
  ]),
};

const PAYER_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  [PayerDecision.PENDING]: new Set([
    PayerDecision.APPROVED,
    PayerDecision.PARTIAL,
    PayerDecision.DENIED,
    PayerDecision.MORE_INFO,
  ]),
  [PayerDecision.MORE_INFO]: new Set([
    PayerDecision.APPROVED,
    PayerDecision.PARTIAL,
    PayerDecision.DENIED,
    PayerDecision.PENDING,
  ]),
  [PayerDecision.APPROVED]: new Set(),
  [PayerDecision.PARTIAL]: new Set([PayerDecision.APPROVED, PayerDecision.DENIED]),
  [PayerDecision.DENIED]: new Set(),
};

export function canTransitionSubmission(
  from: string,
  to: string,
): { ok: boolean; reason: string } {
  if (from === to) return { ok: true, reason: 'idempotent' };
  const allowed = SUBMISSION_TRANSITIONS[from];
  if (!allowed) return { ok: false, reason: `Unknown submission status ${from}` };
  if (!allowed.has(to)) {
    return { ok: false, reason: `Illegal submission transition ${from} → ${to}` };
  }
  return { ok: true, reason: 'allowed' };
}

export function canTransitionPayerDecision(
  from: string,
  to: string,
): { ok: boolean; reason: string } {
  if (from === to) return { ok: true, reason: 'idempotent' };
  const allowed = PAYER_TRANSITIONS[from];
  if (!allowed) return { ok: false, reason: `Unknown payer decision ${from}` };
  if (!allowed.has(to)) {
    return { ok: false, reason: `Illegal payer decision ${from} → ${to}` };
  }
  return { ok: true, reason: 'allowed' };
}

export function canSubmitPacket(input: {
  submissionStatus: string;
  reviewStatus: string;
  missingDocCount: number;
  hasPreauthReview: boolean;
}): { ok: boolean; reason: string } {
  if (!input.hasPreauthReview) {
    return { ok: false, reason: 'HITL confirmation required before submit' };
  }
  if (input.missingDocCount > 0) {
    return { ok: false, reason: 'Missing documents block submit' };
  }
  if (
    input.submissionStatus !== SubmissionStatus.READY &&
    input.submissionStatus !== SubmissionStatus.MORE_INFO &&
    input.submissionStatus !== SubmissionStatus.REJECTED_TECHNICAL
  ) {
    return {
      ok: false,
      reason: `submissionStatus must be Ready (got ${input.submissionStatus})`,
    };
  }
  return { ok: true, reason: 'submit allowed' };
}
