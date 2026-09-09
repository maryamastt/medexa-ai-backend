import { AuthRequirement } from '../../rules/constants/rule-enums';
import { PayerDecision } from '../../preauth/constants/preauth-enums';
import { ReleaseState } from '../../preauth/constants/preauth-enums';
import { PatientDecision, ServiceOrderAuthRequirement } from '../service-orders.constants';
import {
  canPerformService,
  evaluateServiceOrderRelease,
  requiresPatientNotification,
} from './service-order-release.evaluator';

describe('service-order-release.evaluator (WP-174)', () => {
  it('does not require notification for NotRequired auth', () => {
    const input = {
      authRequirement: ServiceOrderAuthRequirement.NotRequired,
      authorizationNumber: null,
      payerDecision: null,
      patientNotifiedAt: null,
      patientDecision: null,
    };
    expect(requiresPatientNotification(input)).toBe(false);
    const result = evaluateServiceOrderRelease(input);
    expect(result.releaseState).toBe(ReleaseState.RELEASED);
    expect(canPerformService(input)).toBe(true);
  });

  it('blocks payer approval alone when notification is required', () => {
    const input = {
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      patientNotifiedAt: null,
      patientDecision: null,
    };
    expect(requiresPatientNotification(input)).toBe(true);
    const result = evaluateServiceOrderRelease(input);
    expect(result.allowed).toBe(false);
    expect(result.releaseState).toBe(ReleaseState.BLOCKED);
    expect(canPerformService(input)).toBe(false);
  });

  it('releases after ProceedSelfPay when authorization is granted', () => {
    const notifiedAt = new Date('2026-01-01T12:00:00.000Z');
    const input = {
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      patientNotifiedAt: notifiedAt,
      patientDecision: PatientDecision.ProceedSelfPay,
    };
    const result = evaluateServiceOrderRelease(input);
    expect(result.releaseState).toBe(ReleaseState.RELEASED);
    expect(canPerformService(input)).toBe(true);
  });

  it('allows self-pay progression after denied payer outcome', () => {
    const input = {
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: null,
      payerDecision: PayerDecision.DENIED,
      patientNotifiedAt: new Date(),
      patientDecision: PatientDecision.ProceedSelfPay,
    };
    const result = evaluateServiceOrderRelease(input);
    expect(result.releaseState).toBe(ReleaseState.RELEASED);
    expect(canPerformService(input)).toBe(true);
  });

  it('keeps Decline blocked', () => {
    const input = {
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      patientNotifiedAt: new Date(),
      patientDecision: PatientDecision.Decline,
    };
    const result = evaluateServiceOrderRelease(input);
    expect(result.releaseState).toBe(ReleaseState.BLOCKED);
    expect(canPerformService(input)).toBe(false);
  });

  it('keeps Deferred blocked', () => {
    const input = {
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.PARTIALLY_APPROVED,
      patientNotifiedAt: new Date(),
      patientDecision: PatientDecision.Deferred,
    };
    const result = evaluateServiceOrderRelease(input);
    expect(result.releaseState).toBe(ReleaseState.BLOCKED);
    expect(canPerformService(input)).toBe(false);
  });

  it('does not require notification while authorization is still pending', () => {
    const input = {
      authRequirement: AuthRequirement.REQUIRED,
      authorizationNumber: null,
      payerDecision: PayerDecision.PENDING,
      patientNotifiedAt: null,
      patientDecision: null,
    };
    expect(requiresPatientNotification(input)).toBe(false);
    expect(evaluateServiceOrderRelease(input).code).toBe('AWAITING_AUTHORIZATION');
  });
});
