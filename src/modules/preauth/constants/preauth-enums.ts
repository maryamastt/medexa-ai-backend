/**
 * Pre-Auth domain vocabulary.
 *
 * ── The rule this file now obeys ───────────────────────────────────────────
 * LLD §3.5 ("Enumeration registry") is the canonical vocabulary, and it says
 * values are *"stored verbatim as shown"*. The API projects SCREAMING_SNAKE at
 * the HTTP edge (API Spec §4.10). Both halves are stated below, and neither is
 * derived by guesswork from the other — see `toApiPayerDecision`.
 *
 * ── What was wrong, and why it mattered more than spelling ─────────────────
 * The three axes had each drifted from §3.5:
 *
 *   ReviewStatus      had  Pending | Ready | InReview | Approved | Rejected | Escalated
 *                     §3.5 NotRequired | Pending | Accepted | Changed | Escalated
 *   SubmissionStatus  had  … | RejectedTechnical | MoreInfo
 *                     §3.5 NotReady | Ready | Submitted | Acknowledged | Rejected
 *   PayerDecision     had  … | Partial | MoreInfo
 *                     §3.5 … | PartiallyApproved | MoreInformationRequired
 *
 * Two of those were load-bearing, not cosmetic:
 *
 *   1. **`Changed` was missing.** WP-133 makes Override set `reviewStatus =
 *      Changed`; with no such value, `REVIEW_STATUS_FOR` mapped *both* Approve
 *      and Override onto `Approved`. The SOW's "six contract dimensions that are
 *      never collapsed" (Group N) exists to keep *what the agent recommended*
 *      distinct from *what the human did*; an override that records itself as an
 *      approval erases exactly that distinction, and with it the divergence
 *      signal the L3 learned-rule loop is built on (WP-112).
 *
 *   2. **`SubmissionStatus.MoreInfo` duplicated the payer axis.** "The payer
 *      wants more information" is a payer decision
 *      (`MoreInformationRequired`, §3.5 DecisionStatus), not a stage of our
 *      send-to-payer lifecycle. Holding it on both axes is the status collapse
 *      the SOW names as *"the single most common modelling error this SOW
 *      guards against"* (Group C). It is removed here; the payer axis carries
 *      it, and submission returns to `Ready` for a corrected resend.
 *
 * ── Reading rows written before this change ────────────────────────────────
 * A data migration rewrites stored values (see
 * `prisma/migrations/*_preauth_status_vocabulary_lld_3_5`). The `normalize*`
 * functions below are the belt to that migration's braces: a row written by an
 * older deployment, or replayed from an outbox payload or an
 * `authorization_request_history` snapshot, still folds onto the canonical value
 * rather than falling through as an unrecognised string. They are deliberately
 * total — an unknown input returns unchanged, so a future value added upstream
 * is passed through rather than silently rewritten to something wrong.
 */

/** LLD §3.5 `ReviewStatus` — axis: what the *human reviewer* did. */
export enum ReviewStatus {
  /** No authorization is gated, so no reviewer is owed a decision. */
  NOT_REQUIRED = 'NotRequired',
  /** Awaiting a human. The SLA clock runs against this state (WP-69). */
  PENDING = 'Pending',
  /** The reviewer accepted the agent's recommendation (WP-132). */
  ACCEPTED = 'Accepted',
  /** The reviewer replaced it, with a mandatory resolution category (WP-133). */
  CHANGED = 'Changed',
  /** Routed for senior review (WP-134). Not a failure — a designed outcome. */
  ESCALATED = 'Escalated',
}

/** LLD §3.5 `SubmissionStatus` — axis: the send-to-payer lifecycle. */
export enum SubmissionStatus {
  NOT_READY = 'NotReady',
  READY = 'Ready',
  SUBMITTED = 'Submitted',
  ACKNOWLEDGED = 'Acknowledged',
  /** Transport/technical rejection. Correct and resend; never a payer verdict. */
  REJECTED = 'Rejected',
}

/** LLD §3.5 `DecisionStatus` — axis: what the *payer* returned. */
export enum PayerDecision {
  PENDING = 'Pending',
  APPROVED = 'Approved',
  PARTIALLY_APPROVED = 'PartiallyApproved',
  DENIED = 'Denied',
  MORE_INFORMATION_REQUIRED = 'MoreInformationRequired',
}

export enum ReleaseState {
  BLOCKED = 'Blocked',
  RELEASED = 'Released',
  PENDING_PATIENT = 'PendingPatient',
}

export enum DocumentKind {
  IMAGING = 'Imaging',
  LAB = 'Lab',
  REFERRAL = 'Referral',
  CLINICAL_NOTE = 'ClinicalNote',
  OTHER = 'Other',
}

/** API Spec §5.6 decision surface for the agent (advisory). */
export type PreauthDecisionCode =
  | 'NOT_REQUIRED'
  | 'READY_FOR_HUMAN_REVIEW'
  | 'BLOCKED_MISSING_INFORMATION'
  | 'BLOCKED_RULE_VIOLATION'
  | 'RULE_NOT_AVAILABLE'
  | 'CONFLICTING_INFORMATION'
  | 'ESCALATION_REQUIRED';

/* ────────────────────────────────────────────────────────────────────────────
   Legacy folding — pre-§3.5 stored values
   ──────────────────────────────────────────────────────────────────────────── */

const LEGACY_REVIEW_STATUS: Readonly<Record<string, ReviewStatus>> = Object.freeze({
  Approved: ReviewStatus.ACCEPTED,
  /*
    `Rejected` and `InReview` have no §3.5 counterpart because they were never
    part of the contract. A reviewer who rejects the recommendation has *changed*
    it — that is WP-133's Override, which is why both fold onto `Changed` rather
    than inventing a sixth value. `InReview` was an unpersisted UI nicety; a case
    a reviewer has merely opened is still awaiting their decision.
  */
  Rejected: ReviewStatus.CHANGED,
  InReview: ReviewStatus.PENDING,
  /*
    `Ready` conflated "nothing blocks this" with "a human has acted". Only the
    latter is a ReviewStatus. Where the requirement itself is NotRequired the
    caller resolves to NOT_REQUIRED; absent that context, awaiting a human is
    the honest reading and the blocked-by-default direction.
  */
  Ready: ReviewStatus.PENDING,
});

const LEGACY_SUBMISSION_STATUS: Readonly<Record<string, SubmissionStatus>> =
  Object.freeze({
    RejectedTechnical: SubmissionStatus.REJECTED,
    /*
      A row parked on the retired `MoreInfo` submission state is, in §3.5 terms,
      one whose payer asked for more information: the payer axis records that,
      and the submission axis is ready to resend once the gap is closed.
    */
    MoreInfo: SubmissionStatus.READY,
  });

const LEGACY_PAYER_DECISION: Readonly<Record<string, PayerDecision>> = Object.freeze({
  Partial: PayerDecision.PARTIALLY_APPROVED,
  MoreInfo: PayerDecision.MORE_INFORMATION_REQUIRED,
});

/**
 * The review states that mean "a human still owes this a decision".
 *
 * This is the predicate the WP-69 SLA sweep selects on, so it is defined once
 * rather than restated at each query: a scan that missed a state would silently
 * stop escalating those rows, and an SLA breach that never fires is invisible by
 * construction — nothing logs the alert that was not raised.
 *
 * The retired `InReview` and `Ready` values are included deliberately. The data
 * migration rewrites stored rows, but a row inserted by an instance still
 * running the previous build during a rolling deploy would otherwise drop out of
 * the sweep for the length of the rollout. Including them costs one index probe
 * and closes that window.
 */
export const REVIEW_STATES_AWAITING_HUMAN: readonly string[] = Object.freeze([
  ReviewStatus.PENDING,
  'InReview',
  'Ready',
]);

/** Fold a stored `review_status` onto the §3.5 vocabulary. Total. */
export function normalizeReviewStatus(value: string): string {
  return LEGACY_REVIEW_STATUS[value] ?? value;
}

/** Fold a stored `submission_status` onto the §3.5 vocabulary. Total. */
export function normalizeSubmissionStatus(value: string): string {
  return LEGACY_SUBMISSION_STATUS[value] ?? value;
}

/** Fold a stored `payer_decision` onto the §3.5 vocabulary. Total. */
export function normalizePayerDecisionValue(value: string): string {
  return LEGACY_PAYER_DECISION[value] ?? value;
}

/* ────────────────────────────────────────────────────────────────────────────
   HTTP-edge projection — API Spec §4.10
   ──────────────────────────────────────────────────────────────────────────── */

function screamingSnake(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}

export function toApiReviewStatus(status: string): string {
  return screamingSnake(normalizeReviewStatus(status));
}

export function toApiSubmissionStatus(status: string): string {
  return screamingSnake(normalizeSubmissionStatus(status));
}

/**
 * Project the payer axis to the wire.
 *
 * Not a mechanical case transform, and this is the reason the transform is not
 * shared: API Spec §5.6 names the ClaimResponse outcome `PARTIAL`, while LLD
 * §3.5 stores `PartiallyApproved`. A naive camel→SNAKE would emit
 * `PARTIALLY_APPROVED`, which is not a value the contract defines and which no
 * spec-conformant client would match. The mapping is therefore stated, not
 * derived.
 */
const API_PAYER_DECISION: Readonly<Record<string, string>> = Object.freeze({
  [PayerDecision.PENDING]: 'PENDING',
  [PayerDecision.APPROVED]: 'APPROVED',
  [PayerDecision.PARTIALLY_APPROVED]: 'PARTIAL',
  [PayerDecision.DENIED]: 'DENIED',
  [PayerDecision.MORE_INFORMATION_REQUIRED]: 'MORE_INFORMATION_REQUIRED',
});

export function toApiPayerDecision(status: string): string {
  const canonical = normalizePayerDecisionValue(status);
  return API_PAYER_DECISION[canonical] ?? screamingSnake(canonical);
}

/**
 * API Spec §4.10 `PreAuthStatus` — the single field a client reads to know where
 * an authorization stands.
 *
 * Derived, never stored. The platform's own model keeps the axes apart on
 * purpose (LLD §3.3.6), so persisting a blended status would reintroduce the
 * collapse from the other direction. It is computed at the edge, from the axes,
 * for the one client-facing field the specification requires.
 *
 * Precedence reads outward-in: the payer's answer, once given, is the status;
 * before that, the human gate; before that, the requirement.
 */
export function derivePreAuthStatus(input: {
  requirement: string;
  reviewStatus: string;
  payerDecision: string;
}): string {
  const payer = normalizePayerDecisionValue(input.payerDecision);
  if (payer === PayerDecision.APPROVED) return 'APPROVED';
  if (payer === PayerDecision.PARTIALLY_APPROVED) return 'PARTIAL';
  if (payer === PayerDecision.DENIED) return 'DENIED';

  if (input.requirement === 'NotRequired') return 'NOT_REQUIRED';

  const review = normalizeReviewStatus(input.reviewStatus);
  if (review === ReviewStatus.PENDING || review === ReviewStatus.ESCALATED) {
    return 'PENDING_HUMAN_REVIEW';
  }
  /*
    Accepted or Changed with no payer answer yet: a determination has been made
    and is on its way, so the honest report is that authorization is required —
    `RECOMMENDED` is reserved for a requirement the policy table did not mandate
    but the rule layers advise obtaining.
  */
  return 'REQUIRED';
}
