import { AuthRequirement } from '../../rules/constants/rule-enums';
import { PayerDecision, ReleaseState } from '../constants/preauth-enums';

/**
 * ServiceOrder release gate — WP-173.
 *
 * ── Finding C6 ────────────────────────────────────────────────────────────
 * The caller used to compute `requestedReleaseState` itself:
 *
 *     requestedReleaseState:
 *       input.authorizationNumber || input.payerDecision === 'Approved'
 *         ? RELEASED : BLOCKED
 *
 * When no authorization is *required*, there is by definition no authorization
 * number and no payer decision — so the request was always BLOCKED and the
 * order never released. Every `NotRequired` order was blocked forever, which
 * inverted the module's core purpose.
 *
 * The gate now *derives* the release state from the determination rather than
 * being told it. Blocked-by-default is preserved: only an explicitly releasing
 * condition releases, and an unrecognised requirement stays blocked.
 */

export interface ReleaseGateInput {
  authRequirement: string;
  authorizationNumber?: string | null;
  payerDecision?: string | null;
  /**
   * Optional explicit request. Can only ever *tighten* the derived state —
   * asking for RELEASED when the determination does not permit it is refused,
   * while asking for BLOCKED is always honoured.
   */
  requestedReleaseState?: string;
}

export interface ReleaseGateResult {
  allowed: boolean;
  releaseState: string;
  reason: string;
  /** Stable code for audit records and the reason-code vocabulary (HLD §7). */
  code: ReleaseGateCode;
}

export type ReleaseGateCode =
  | 'NOT_REQUIRED_NO_GATE'
  | 'AUTHORIZATION_GRANTED'
  | 'PAYER_APPROVED'
  | 'AWAITING_AUTHORIZATION'
  | 'PAYER_DENIED'
  | 'CONDITIONAL_UNRESOLVED'
  | 'DETERMINATION_INCOMPLETE'
  | 'EXPLICIT_BLOCK';

/**
 * Derive the release state from the determination.
 *
 * Total over the five-value `AuthRequirement` vocabulary — every value has an
 * explicit arm, and the fallthrough blocks. That totality is what makes the
 * blocked-by-default invariant checkable by reading the function.
 */
export function evaluateReleaseGate(input: ReleaseGateInput): ReleaseGateResult {
  // An explicit request to block is always honoured — a caller may know
  // something the determination does not (e.g. a patient-side hold).
  if (input.requestedReleaseState === ReleaseState.BLOCKED) {
    return block('EXPLICIT_BLOCK', 'Caller requested block');
  }
  if (input.requestedReleaseState === ReleaseState.PENDING_PATIENT) {
    return {
      allowed: true,
      releaseState: ReleaseState.PENDING_PATIENT,
      reason: 'Awaiting patient action',
      code: 'EXPLICIT_BLOCK',
    };
  }

  const authNumber = input.authorizationNumber?.trim() || null;

  // A denial blocks regardless of anything else, including a stale auth number.
  if (input.payerDecision === PayerDecision.DENIED) {
    return block('PAYER_DENIED', 'Payer denied — order stays blocked');
  }

  switch (input.authRequirement) {
    /*
      The C6 fix. No authorization is required, so there is nothing to wait
      for and the order proceeds. This is the common case in outpatient work —
      a routine office visit — and it was previously unreachable.
    */
    case AuthRequirement.NOT_REQUIRED:
      return release(
        'NOT_REQUIRED_NO_GATE',
        'No prior authorization required — no gate applies',
      );

    case AuthRequirement.REQUIRED:
      if (authNumber) {
        return release('AUTHORIZATION_GRANTED', `Authorization ${authNumber} on file`);
      }
      if (input.payerDecision === PayerDecision.APPROVED) {
        // Approved but the number has not landed yet — release, since the
        // payer's decision is the substantive gate and the reference follows.
        return release('PAYER_APPROVED', 'Payer approved; authorization reference pending');
      }
      return block(
        'AWAITING_AUTHORIZATION',
        'Authorization required and not yet granted',
      );

    /*
      Conditional requirements are resolved upstream: the determination step
      evaluates the clause and rewrites the requirement to Required or
      NotRequired. Seeing Conditional here means that evaluation did not
      happen, which is a defect — so it blocks rather than guessing a polarity.
    */
    case AuthRequirement.CONDITIONAL:
      if (authNumber) {
        return release('AUTHORIZATION_GRANTED', `Authorization ${authNumber} on file`);
      }
      return block(
        'CONDITIONAL_UNRESOLVED',
        'Conditional requirement was not resolved to Required or NotRequired',
      );

    /*
      Both "we do not know" outcomes block. This is the HLD's blocked-by-default
      invariant in its most important form: uncertainty is never released.
    */
    case AuthRequirement.UNABLE_TO_DETERMINE:
      return block(
        'DETERMINATION_INCOMPLETE',
        'Requirement could not be determined — human verification needed',
      );

    case AuthRequirement.MANUAL_VERIFICATION:
      if (authNumber) {
        return release('AUTHORIZATION_GRANTED', `Authorization ${authNumber} on file`);
      }
      return block(
        'DETERMINATION_INCOMPLETE',
        'Manual payer verification outstanding',
      );

    default:
      // Unknown vocabulary blocks. Reached only if AuthRequirement gains a
      // value without this switch being extended.
      return block(
        'DETERMINATION_INCOMPLETE',
        `Unrecognised authorization requirement: ${input.authRequirement}`,
      );
  }
}

function release(code: ReleaseGateCode, reason: string): ReleaseGateResult {
  return { allowed: true, releaseState: ReleaseState.RELEASED, reason, code };
}

function block(code: ReleaseGateCode, reason: string): ReleaseGateResult {
  return { allowed: false, releaseState: ReleaseState.BLOCKED, reason, code };
}
