import { AuthRequirement } from '../../rules/constants/rule-enums';
import { AssessmentService } from './assessment.service';

const TENANT = '4bd2f2ff-bc6c-4c62-8f21-af531b2c9016';
const ORDER = 'c3a749a1-41dc-456e-a8d9-134f0a958a1b';
const AUTH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function baseMocks() {
  const authorizationRequest = {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
  const outboxEvent = { create: jest.fn() };

  /*
    One update mock, reachable through both handles.

    The service used to create the AuthorizationRequest on `prisma.db` and then
    update it inside a second transaction from `withTenantTx`, and this fixture
    mirrored that by giving each handle its own mocks. That split is exactly
    what made a first assessment fail against a real database — the second
    transaction could not see a create the first had not committed — so the
    service now does both on the ambient transaction.

    `tx` is kept as an alias onto the same jest functions rather than deleted,
    so the existing assertions still address the calls they were written for and
    a future reader can see that the two handles are deliberately the same
    thing now, not accidentally duplicated.
  */
  const authUpdate = jest.fn().mockResolvedValue({
    id: AUTH_ID,
    version: 2,
    documentRequirements: [],
    ruleLayerResults: [],
    serviceOrder: { id: ORDER },
  });
  authorizationRequest.update = authUpdate;

  const tx = {
    authorizationRequest: { update: authUpdate },
    outboxEvent,
  };

  const prisma = {
    enabled: true,
    db: {
      authorizationRequest,
      outboxEvent,
      documentRequirement: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
      ruleLayerResult: { deleteMany: jest.fn(), create: jest.fn() },
    },
    withTenantTx: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };

  const clinicalFacts = {
    loadOrderContext: jest.fn().mockResolvedValue({
      serviceOrderId: ORDER,
      tenantId: TENANT,
      visitId: 'visit-1',
      encounterId: 'enc-1',
      procedureCode: '70551',
      description: 'MRI',
      authRequirement: AuthRequirement.REQUIRED,
      authorizationNumber: null,
      releaseState: 'Blocked',
      noteId: null,
      payerName: 'Daman',
      payerCode: 'DAMAN',
      planName: null,
      caseId: 'case-1',
      facilityId: null,
      encounterClass: 'Outpatient',
      eligibilityAuthRequired: true,
      diagnosisCodes: [],
      facts: {},
    }),
  };

  const policyLookup = {
    lookup: jest.fn().mockResolvedValue({
      found: true,
      requirement: AuthRequirement.REQUIRED,
      requiredDocs: ['MRI report'],
      policyRef: 'PA-MRI-01',
      condition: null,
    }),
    evaluatePolicyCondition: jest.fn().mockReturnValue({ failed: false }),
  };

  const medicalNecessity = {
    evaluate: jest.fn().mockResolvedValue({
      layers: [
        {
          layer: 'MedexaBusiness',
          outcome: 'Pass',
          needsEscalation: false,
          matches: [
            {
              ruleId: 'r1',
              source: 'Medexa',
              code: 'PA-MRI-01',
              outcome: 'Pass',
              handling: 'Meets criteria',
            },
          ],
        },
      ],
    }),
  };

  const documentGap = {
    buildSpecsFromPolicyAndRules: jest.fn().mockReturnValue([{ label: 'MRI report' }]),
    syncRequirements: jest.fn().mockResolvedValue({
      missing: 1,
      total: 1,
      rows: [{ label: 'MRI report', kind: 'Clinical', state: 'Missing' }],
    }),
  };

  const citations = { persistLayers: jest.fn().mockResolvedValue(1) };
  const releaseGate = { syncOrderFromAuth: jest.fn().mockResolvedValue(undefined) };

  return {
    prisma,
    tx,
    authorizationRequest,
    clinicalFacts,
    policyLookup,
    medicalNecessity,
    documentGap,
    citations,
    releaseGate,
  };
}

function buildService(mocks: ReturnType<typeof baseMocks>) {
  return new AssessmentService(
    mocks.clinicalFacts as never,
    mocks.policyLookup as never,
    mocks.medicalNecessity as never,
    mocks.documentGap as never,
    mocks.citations as never,
    mocks.releaseGate as never,
    mocks.prisma as never,
  );
}

describe('AssessmentService — re-assess upsert', () => {
  it('creates AuthorizationRequest on first assess', async () => {
    const mocks = baseMocks();
    mocks.authorizationRequest.findFirst.mockResolvedValue(null);
    mocks.authorizationRequest.create.mockResolvedValue({
      id: AUTH_ID,
      version: 1,
      necessityNarrative: '',
    });

    const service = buildService(mocks);
    const result = await service.assess({
      tenantId: TENANT,
      serviceOrderId: ORDER,
      actor: 'tester',
    });

    expect(mocks.authorizationRequest.create).toHaveBeenCalledTimes(1);
    expect(mocks.authorizationRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ serviceOrderId: ORDER, tenantId: TENANT }),
      }),
    );
    expect(result.event?.name).toBe('preauth.pending_review');
    expect(mocks.tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ topic: 'preauth.pending_review' }),
      }),
    );
  });

  it('reuses AuthorizationRequest on second assess and emits preauth.reassessed', async () => {
    const mocks = baseMocks();
    mocks.authorizationRequest.findFirst.mockResolvedValue({
      id: AUTH_ID,
      version: 3,
      necessityNarrative: 'Existing narrative',
    });

    const service = buildService(mocks);
    const result = await service.assess({
      tenantId: TENANT,
      serviceOrderId: ORDER,
      actor: 'tester',
    });

    expect(mocks.authorizationRequest.create).not.toHaveBeenCalled();
    expect(mocks.documentGap.syncRequirements).toHaveBeenCalledWith(
      TENANT,
      AUTH_ID,
      expect.any(Array),
      'tester',
      AUTH_ID,
      'Blocked',
    );
    expect(result.event?.name).toBe('preauth.reassessed');
    expect(mocks.tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ topic: 'preauth.reassessed' }),
      }),
    );
  });
});
