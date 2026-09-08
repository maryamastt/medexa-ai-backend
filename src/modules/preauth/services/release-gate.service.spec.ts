import { AuthRequirement } from '../../rules/constants/rule-enums';
import { PayerDecision, ReleaseState } from '../constants/preauth-enums';
import { PatientDecision } from '../../service-orders/service-orders.constants';
import { ReleaseGateService } from './release-gate.service';

const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR = 'clinician-1';

describe('ReleaseGateService.syncOrderFromAuth (WP-174)', () => {
  let service: ReleaseGateService;
  let order: Record<string, unknown>;
  let updatedData: Record<string, unknown> | null;

  beforeEach(() => {
    updatedData = null;
    order = {
      id: ORDER_ID,
      tenantId: TENANT_ID,
      authorizationNumber: null,
      patientNotifiedAt: null,
      patientDecision: null,
      releaseBlockCode: null,
      releaseState: ReleaseState.BLOCKED,
    };
    const prisma = {
      enabled: true,
      db: {
        serviceOrder: {
          findFirst: jest.fn(async () => ({ ...order })),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            updatedData = data;
            return { ...order, ...data };
          }),
        },
      },
    };
    service = new ReleaseGateService(prisma as never);
  });

  it('does not persist Released when payer approved but patient notification is required and missing', async () => {
    order.releaseState = ReleaseState.RELEASED;

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.BLOCKED);
    expect(updatedData?.releaseBlockReason).toMatch(/Patient notification/i);
  });

  it('keeps order Blocked before notification when auth outcome is known', async () => {
    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.BLOCKED);
    expect(updatedData?.releaseBlockCode).toBe('EXPLICIT_BLOCK');
  });

  it('persists Released after valid ProceedSelfPay notification decision', async () => {
    order.patientNotifiedAt = new Date('2026-01-01T12:00:00.000Z');
    order.patientDecision = PatientDecision.ProceedSelfPay;

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.RELEASED);
    expect(updatedData?.releaseBlockCode).toBe('AUTHORIZATION_GRANTED');
  });

  it('persists Blocked after Decline even when payer approved', async () => {
    order.patientNotifiedAt = new Date('2026-01-01T12:00:00.000Z');
    order.patientDecision = PatientDecision.Decline;

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.BLOCKED);
    expect(updatedData?.releaseBlockReason).toMatch(/declined/i);
  });

  it('persists Blocked after Deferred even when payer approved', async () => {
    order.patientNotifiedAt = new Date('2026-01-01T12:00:00.000Z');
    order.patientDecision = PatientDecision.Deferred;

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.BLOCKED);
    expect(updatedData?.releaseBlockReason).toMatch(/deferred/i);
  });

  it('corrects stale Released order to Blocked when notification is still outstanding', async () => {
    order.releaseState = ReleaseState.RELEASED;
    order.releaseBlockCode = 'AUTHORIZATION_GRANTED';
    order.releaseBlockReason = 'Authorization AUTH-123 on file';

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: 'AUTH-123',
      payerDecision: PayerDecision.APPROVED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.BLOCKED);
    expect(updatedData?.releaseBlockReason).toMatch(/Patient notification/i);
  });

  it('persists Released for denied payer outcome with ProceedSelfPay self-pay rule', async () => {
    order.patientNotifiedAt = new Date('2026-01-01T12:00:00.000Z');
    order.patientDecision = PatientDecision.ProceedSelfPay;

    await service.syncOrderFromAuth({
      tenantId: TENANT_ID,
      serviceOrderId: ORDER_ID,
      requirement: AuthRequirement.REQUIRED,
      authorizationNumber: null,
      payerDecision: PayerDecision.DENIED,
      actor: ACTOR,
    });

    expect(updatedData?.releaseState).toBe(ReleaseState.RELEASED);
    expect(updatedData?.releaseBlockReason).toMatch(/self-pay/i);
  });
});
