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
    SubmissionStatus.REJECTED,
  ]),
  /*
    `Acknowledged → Ready` is the more-information path. The payer asking for
    more is recorded on the *payer* axis (`MoreInformationRequired`); what it
    means for the submission axis is simply that a corrected packet may be sent
    again. Holding a `MoreInfo` value here as well would state one fact on two
    axes, which is the collapse LLD §3.3.4 and the SOW both forbid.
  */
  [SubmissionStatus.ACKNOWLEDGED]: new Set([SubmissionStatus.READY]),
  [SubmissionStatus.REJECTED]: new Set([
    SubmissionStatus.READY,
    SubmissionStatus.SUBMITTED,
  ]),
};

const PAYER_TRANSITIONS: Record<string, ReadonlySet<string>> = {
  [PayerDecision.PENDING]: new Set([
    PayerDecision.APPROVED,
    PayerDecision.PARTIALLY_APPROVED,
    PayerDecision.DENIED,
    PayerDecision.MORE_INFORMATION_REQUIRED,
  ]),
  [PayerDecision.MORE_INFORMATION_REQUIRED]: new Set([
    PayerDecision.APPROVED,
    PayerDecision.PARTIALLY_APPROVED,
    PayerDecision.DENIED,
    PayerDecision.PENDING,
  ]),
  [PayerDecision.APPROVED]: new Set(),
  [PayerDecision.PARTIALLY_APPROVED]: new Set([
    PayerDecision.APPROVED,
    PayerDecision.DENIED,
  ]),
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
    input.submissionStatus !== SubmissionStatus.REJECTED
  ) {
    return {
      ok: false,
      reason: `submissionStatus must be Ready (got ${input.submissionStatus})`,
    };
  }
  return { ok: true, reason: 'submit allowed' };
}
