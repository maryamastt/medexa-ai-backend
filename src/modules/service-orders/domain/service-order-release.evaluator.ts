import { AuthRequirement } from '../../rules/constants/rule-enums';
import { PayerDecision, ReleaseState } from '../../preauth/constants/preauth-enums';
import {
  evaluateReleaseGate,
  type ReleaseGateCode,
  type ReleaseGateResult,
} from '../../preauth/domain/release-gate';
import {
  PatientDecision,
  ServiceOrderAuthRequirement,
} from '../service-orders.constants';

export type ServiceOrderReleaseInput = {
  authRequirement: string;
  authorizationNumber?: string | null;
  payerDecision?: string | null;
  patientNotifiedAt?: Date | null;
  patientDecision?: string | null;
  releaseBlockCode?: string | null;
  /** Explicit hold from caller — may tighten, never widen. */
  requestedReleaseState?: string;
};

/**
 * WP-174: deterministic release evaluator combining WP-173 auth gate + patient notification.
 *
 * Payer approval alone never releases performance when patient notification is required.
 */
export function evaluateServiceOrderRelease(input: ServiceOrderReleaseInput): ReleaseGateResult {
  const authGate = evaluateReleaseGate({
    authRequirement: input.authRequirement,
    authorizationNumber: input.authorizationNumber,
    payerDecision: input.payerDecision,
    requestedReleaseState: input.requestedReleaseState,
  });

  if (
    input.requestedReleaseState === ReleaseState.BLOCKED
    || input.requestedReleaseState === ReleaseState.PENDING_PATIENT
  ) {
    return authGate;
  }

  if (!requiresPatientNotification(input, authGate)) {
    return authGate;
  }

  if (!input.patientNotifiedAt || !input.patientDecision) {
    return block(
      'EXPLICIT_BLOCK',
      'Patient notification and decision required before service release',
      ReleaseState.BLOCKED,
    );
  }

  switch (input.patientDecision) {
    case PatientDecision.ProceedSelfPay:
      return evaluateProceedSelfPay(input, authGate);
    case PatientDecision.Decline:
      return block('EXPLICIT_BLOCK', 'Patient declined the service', ReleaseState.BLOCKED);
    case PatientDecision.Deferred:
      return block('EXPLICIT_BLOCK', 'Patient deferred the decision', ReleaseState.BLOCKED);
    default:
      return block(
        'EXPLICIT_BLOCK',
        `Unrecognised patient decision: ${input.patientDecision}`,
        ReleaseState.BLOCKED,
      );
  }
}

export function requiresPatientNotification(
  input: ServiceOrderReleaseInput,
  authGate?: ReleaseGateResult,
): boolean {
  if (input.authRequirement === ServiceOrderAuthRequirement.NotRequired) {
    return false;
  }

  const gate = authGate ?? evaluateReleaseGate({
    authRequirement: input.authRequirement,
    authorizationNumber: input.authorizationNumber,
    payerDecision: input.payerDecision,
  });

  if (
    gate.code === 'AWAITING_AUTHORIZATION'
    || gate.code === 'DETERMINATION_INCOMPLETE'
    || gate.code === 'CONDITIONAL_UNRESOLVED'
  ) {
    return false;
  }

  const payerDecision = input.payerDecision ?? null;
  const hasAuthOutcome =
    Boolean(input.authorizationNumber?.trim())
    || gate.code === 'AUTHORIZATION_GRANTED'
    || gate.code === 'PAYER_APPROVED'
    || gate.code === 'PAYER_DENIED'
    || payerDecision === PayerDecision.APPROVED
    || payerDecision === PayerDecision.PARTIALLY_APPROVED
    || payerDecision === PayerDecision.DENIED;

  return (
    input.authRequirement === ServiceOrderAuthRequirement.Required
    || input.authRequirement === ServiceOrderAuthRequirement.Conditional
  ) && hasAuthOutcome;
}

export function canPerformService(input: ServiceOrderReleaseInput): boolean {
  const result = evaluateServiceOrderRelease(input);
  return result.allowed && result.releaseState === ReleaseState.RELEASED;
}

function evaluateProceedSelfPay(
  input: ServiceOrderReleaseInput,
  authGate: ReleaseGateResult,
): ReleaseGateResult {
  const payerDecision = input.payerDecision ?? null;
  const selfPayPath =
    authGate.code === 'PAYER_DENIED'
    || payerDecision === PayerDecision.DENIED
    || payerDecision === PayerDecision.PARTIALLY_APPROVED;

  if (selfPayPath) {
    return release('NOT_REQUIRED_NO_GATE', 'Patient chose self-pay after payer outcome');
  }

  if (authGate.allowed) {
    return release(
      authGate.code === 'AUTHORIZATION_GRANTED' ? 'AUTHORIZATION_GRANTED' : 'PAYER_APPROVED',
      'Patient notified and chose to proceed',
    );
  }

  return block(
    'EXPLICIT_BLOCK',
    'Patient chose to proceed but authorization requirements are not satisfied',
    ReleaseState.BLOCKED,
  );
}

function release(code: ReleaseGateCode, reason: string): ReleaseGateResult {
  return { allowed: true, releaseState: ReleaseState.RELEASED, reason, code };
}

function block(
  code: ReleaseGateCode,
  reason: string,
  releaseState: string = ReleaseState.BLOCKED,
): ReleaseGateResult {
  return { allowed: false, releaseState, reason, code };
}

export function isValidPatientDecision(value: string): value is (typeof PatientDecision)[keyof typeof PatientDecision] {
  return Object.values(PatientDecision).includes(value as (typeof PatientDecision)[keyof typeof PatientDecision]);
}
