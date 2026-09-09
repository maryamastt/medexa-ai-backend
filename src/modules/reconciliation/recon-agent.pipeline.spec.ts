import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AgentMode } from '../../common/enums';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { DenialsService } from '../denials/denials.service';
import { ReconAgentInput } from './contracts/recon-agent.contracts';
import { ReconciliationRepository } from './reconciliation.repository';
import { ReconciliationService } from './reconciliation.service';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { LineClassificationService } from './services/line-classification.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';
import { GraduationService } from './services/graduation.service';
import { ReversalNettingService } from './services/reversal-netting.service';
import { CrossEraMatcherService } from './services/cross-era-matcher.service';
import { RemittanceAdjustmentLedgerService } from './services/remittance-adjustment-ledger.service';
import { OverpaymentCaseService } from './services/overpayment-case.service';
import { PlbAllocationService } from './services/plb-allocation.service';
import { CrossEraSuggestionService } from './services/cross-era-suggestion.service';
import { ReconStateService } from './services/recon-state.service';
import { ReconVarianceManagerService } from './services/recon-variance-manager.service';
import { ReconWorklistService } from './services/recon-worklist.service';
import { ReconExecutionService } from './services/recon-execution.service';
import { ReconExceptionResolutionService } from './services/recon-exception-resolution.service';
import { ReconReviewService } from './services/recon-review.service';
import { InvestigationStatus, ReconStatus, SubmissionStatus } from './enums';
import {
  DEMO_RECONCILIATION_EXECUTION_CONTEXT,
  ReconciliationExecutionContext,
} from './reconciliation-execution-context';

const denialsStub = {
  ingestReconHandoff: jest.fn(async (input: Record<string, unknown>) => ({
    id: '11111111-1111-4111-8111-111111111111',
    denial_id: input.varianceId ?? 'v1',
    denial_number: 'APL-TEST',
    claimId: input.claimId,
    patientName: '—',
    payer: input.payerId,
    amountAed: input.amountAed,
    denialCode: input.denialCode,
    denialReason: input.denialReason,
    status: 'Pending',
    filedAt: new Date().toISOString(),
  })),
  createDenialFromVariance: jest.fn(async () => {
    throw new Error('no db in unit test');
  }),
  upsertDenial: jest.fn(async (i: Record<string, unknown>) => i),
};

const prismaStub = {
  canPersist: () => false,
};

describe('Reconciliation Agent Full Pipeline (WP-87 / Phase 6 Spec)', () => {
  let agent: ReconciliationAgent;
  let service: ReconciliationService;
  let graduation: GraduationService;
  let prevDemoRun: string | undefined;
  let resolveAgentModeSpy: jest.SpyInstance;

  beforeAll(async () => {
    prevDemoRun = process.env.DEMO_RUN_ENABLED;
    delete process.env.DEMO_RUN_ENABLED;
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true })],
      providers: [
        ReconciliationService,
        ReconStateService,
        ReconVarianceManagerService,
        ReconWorklistService,
        ReconExecutionService,
        ReconExceptionResolutionService,
        ReconReviewService,
        ReconciliationAgent,
        RemittanceIngestService,
        LineMatchingService,
        LineClassificationService,
        RollupService,
        ExceptionGateService,
        PaymentPostingService,
        VarianceService,
        AppealScoringService,
        ReversalNettingService,
        CrossEraMatcherService,
        RemittanceAdjustmentLedgerService,
        OverpaymentCaseService,
        PlbAllocationService,
        CrossEraSuggestionService,
        { provide: DenialsService, useValue: denialsStub },
        {
          provide: ReconciliationRepository,
          useValue: {
            canPersist: () => false,
            findAcknowledgedSpine: async () => null,
            hasTransactionReference: async () => false,
            ensureSpine: async () => null,
            saveIngestGraph: async () => undefined,
            upsertVariance: async () => undefined,
            updateReconciliation: async () => undefined,
            updateCasePayment: async () => undefined,
            saveAgentDecisionFeedback: async () => undefined,
            bumpGraduationAccuracy: async () => undefined,
            createDivergenceRecord: async () => undefined,
            findReconciliation: async () => null,
            getGraduationCellMode: async () => null,
            listGraduationCells: async () => [],
            getOrCreateGraduationCell: async () => ({
              id: 'cell-1',
              tenantId: 't',
              agentId: 'reconciliation',
              payer: 'p',
              mode: 'SHADOW',
              accuracy: 0,
              cases: 0,
            }),
            upsertGraduationCell: async (_t: string, input: Record<string, unknown>) => ({
              id: 'cell-1',
              tenantId: 't',
              agentId: 'reconciliation',
              payer: String(input.payer ?? 'p'),
              mode: String(input.mode ?? 'SHADOW'),
              accuracy: Number(input.accuracy ?? 0),
              cases: Number(input.cases ?? 0),
            }),
            writeShadowComparison: async () => ({ id: 'shadow-1' }),
            listDivergences: async () => [],
            getDivergence: async () => null,
            resolveDivergence: async () => null,
            listLearningEvents: async () => [],
            createLearningEvent: async () => undefined,
            getTenantReconMateriality: async () => null,
            appendReconAudit: async () => undefined,
            updateShadowComparisonOutcome: async () => undefined,
            loadWorklistContext: async () => ({
              remittances: [],
              reconciliations: [],
              cases: [],
              variances: [],
              exceptions: [],
            }),
          },
        },
        { provide: PrismaService, useValue: prismaStub },
        GraduationService,
      ],
    }).compile();
    delete process.env.DEMO_RUN_ENABLED;
    agent = moduleRef.get(ReconciliationAgent);
    service = moduleRef.get(ReconciliationService);
    graduation = moduleRef.get(GraduationService);
    resolveAgentModeSpy = jest
      .spyOn(graduation, 'resolveAgentMode')
      .mockResolvedValue(AgentMode.AUTONOMOUS);
  });

  beforeEach(() => {
    delete process.env.DEMO_RUN_ENABLED;
    resolveAgentModeSpy.mockClear();
    resolveAgentModeSpy.mockResolvedValue(AgentMode.AUTONOMOUS);
  });

  afterAll(() => {
    resolveAgentModeSpy.mockRestore();
    if (prevDemoRun === undefined) delete process.env.DEMO_RUN_ENABLED;
    else process.env.DEMO_RUN_ENABLED = prevDemoRun;
  });

  const baseInput = (over: Partial<ReconAgentInput> = {}): ReconAgentInput => ({
    mode: AgentMode.AUTONOMOUS,
    materialityToleranceAed: 0,
    claim: {
      claimId: 'CLM-AUTO-1',
      caseId: 'case-auto-1',
      payerId: 'INS026',
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      activities: [{ activityId: 'A1', code: '99213', netAed: 100 }],
    },
    era: {
      remittanceId: 'rem-auto-1',
      paymentReference: 'BT-AUTO',
      dateSettlement: '2026-08-21',
      idPayer: 'INS026',
      parseErrors: [],
      lines: [
        {
          activityId: 'A1',
          code: '99213',
          netAed: 100,
          paymentAmountAed: 100,
          denialCodeId: null,
        },
      ],
    },
    openExceptionActivityIds: [],
    hasOpenVariance: false,
    ...over,
  });

  describe('reconciliation execution context mode resolution', () => {
    const resolveMode = (context?: ReconciliationExecutionContext) =>
      (
        service as unknown as {
          resolveAgentMode: (
            tenantId: string,
            payerId: string,
            executionContext?: ReconciliationExecutionContext,
          ) => Promise<AgentMode>;
        }
      ).resolveAgentMode('tenant-mode', 'payer-mode', context);

    it('forces AUTONOMOUS for the trusted demo execution context', async () => {
      resolveAgentModeSpy.mockResolvedValue(AgentMode.SHADOW);

      await expect(
        resolveMode(DEMO_RECONCILIATION_EXECUTION_CONTEXT),
      ).resolves.toBe(AgentMode.AUTONOMOUS);
      expect(resolveAgentModeSpy).not.toHaveBeenCalled();
    });

    it.each([
      AgentMode.ASSIST,
      AgentMode.SHADOW,
      AgentMode.AUTONOMOUS,
    ])('preserves GraduationService mode %s for normal reconciliation', async (mode) => {
      resolveAgentModeSpy.mockResolvedValue(mode);

      await expect(resolveMode()).resolves.toBe(mode);
      expect(resolveAgentModeSpy).toHaveBeenCalledWith('tenant-mode', 'payer-mode');
    });

    it('does not trust a user-shaped demo marker from a normal request', async () => {
      resolveAgentModeSpy.mockResolvedValue(AgentMode.SHADOW);
      const userShapedContext = {
        demoRun: true,
        headers: { 'x-demo-run': 'true' },
      };

      await expect(resolveMode(userShapedContext)).resolves.toBe(AgentMode.SHADOW);
      expect(resolveAgentModeSpy).toHaveBeenCalledWith('tenant-mode', 'payer-mode');
    });
  });

  it('evaluate returns lean output keys (token-minimal contract)', () => {
    const out = agent.evaluate(baseInput());
    expect(Object.keys(out).sort()).toEqual(
      [
        'actions',
        'agentKey',
        'citedRuleIds',
        'confidence',
        'decision',
        'exceptions',
        'explanation',
        'lines',
        'recommendedAction',
        'rollup',
      ].sort(),
    );
    expect(out.actions.shouldPost).toBe(true);
    expect(out.rollup.status).toBe(ReconStatus.MATCHED);
  });

  it('Underpaid with denial code opens varianceCase + denialHandoff', () => {
    const out = agent.evaluate(
      baseInput({
        claim: {
          claimId: 'CLM-AUTO-2',
          caseId: 'case-auto-2',
          payerId: 'INS026',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          activities: [{ activityId: 'A1', code: '99214', netAed: 210 }],
        },
        era: {
          remittanceId: 'rem-auto-2',
          paymentReference: 'BT-U',
          dateSettlement: '2026-08-21',
          idPayer: 'INS026',
          parseErrors: [],
          lines: [
            {
              activityId: 'A1',
              code: '99214',
              netAed: 210,
              paymentAmountAed: 0,
              denialCodeId: 'PRCE-002',
            },
          ],
        },
      }),
    );
    expect(out.rollup.status).toBe(ReconStatus.UNDERPAID);
    expect(out.actions.denialHandoff?.denialCode).toBe('PRCE-002');
  });

  it('Unmatched opens investigation and blocks post', () => {
    const out = agent.evaluate(
      baseInput({
        claim: {
          claimId: 'CLM-AUTO-4',
          caseId: 'case-auto-4',
          payerId: 'INS026',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          activities: [{ activityId: 'BILLED', code: '99213', netAed: 100 }],
        },
        era: {
          remittanceId: 'rem-auto-4',
          paymentReference: 'BT-X',
          dateSettlement: null,
          idPayer: null,
          parseErrors: [],
          lines: [
            {
              activityId: 'EXTRA',
              code: '99215',
              netAed: 50,
              paymentAmountAed: 0,
              denialCodeId: null,
            },
          ],
        },
      }),
    );
    expect(out.rollup.investigationStatus).toBe(InvestigationStatus.OPEN);
    expect(out.actions.shouldPost).toBe(false);
  });

  it('ingest auto-creates variance; Accept/Reject Group L feedback', async () => {
    await service.ingestRemittance(
      {
        paymentReference: 'BT-GL',
        allowSyntheticClaim: true,
        claimRef: 'CLM-GL',
        submittedActivities: [{ activityId: 'G1', code: '99213', netAed: 150 }],
        lines: [
          {
            activityId: 'G1',
            code: '99213',
            netAed: 150,
            paymentAmountAed: 0,
            denialCode: 'AUTH-001',
          },
        ],
      },
      'tenant-gl',
    );

    const detail = await service.getCaseReconciliation('CLM-GL', 'tenant-gl');
    expect(detail.status).toBe(ReconStatus.UNDERPAID);
    expect(detail.variance_case).toBeTruthy();

    const accepted = await service.reviewAgentDecision(
      'CLM-GL',
      { decision: 'accept' },
      'tenant-gl',
      'reviewer-1',
    );
    expect(accepted.human_review_status).toBe('accepted');

    await service.ingestRemittance(
      {
        paymentReference: 'BT-GL2',
        allowSyntheticClaim: true,
        claimRef: 'CLM-GL2',
        lines: [
          {
            activityId: 'G2',
            code: '99214',
            netAed: 200,
            paymentAmountAed: 50,
            denialCode: 'PRCE-002',
          },
        ],
      },
      'tenant-gl',
    );
    const rejected = await service.reviewAgentDecision(
      'CLM-GL2',
      {
        decision: 'reject',
        reasonCategory: 'human-reviewer-correction',
        overrideReason: 'Wrong reason code',
      },
      'tenant-gl',
      'reviewer-1',
    );
    expect(rejected.human_review_status).toBe('rejected');
  });

  it('ASSIST ingest does not open variance; Accept applies side effects', async () => {
    resolveAgentModeSpy.mockResolvedValue(AgentMode.ASSIST);
    await service.ingestRemittance(
        {
          paymentReference: 'BT-ASSIST',
          allowSyntheticClaim: true,
          claimRef: 'CLM-ASSIST',
          lines: [
            {
              activityId: 'A1',
              code: '99213',
              netAed: 150,
              paymentAmountAed: 0,
              denialCode: 'AUTH-001',
            },
          ],
        },
        'tenant-assist',
      );
      const before = await service.getCaseReconciliation('CLM-ASSIST', 'tenant-assist');
      expect(before.decision).toBeTruthy();
      expect(before.variance_case).toBeFalsy();
      expect(before.human_review_status).toBe('pending');

      const accepted = await service.reviewAgentDecision(
        'CLM-ASSIST',
        { decision: 'accept' },
        'tenant-assist',
        'reviewer-assist',
      );
      expect(accepted.human_review_status).toBe('accepted');
      const after = await service.getCaseReconciliation('CLM-ASSIST', 'tenant-assist');
      expect(after.variance_case).toBeTruthy();
  });

  it('ASSIST Reject without category fails; with category does not apply', async () => {
    resolveAgentModeSpy.mockResolvedValue(AgentMode.ASSIST);
    await service.ingestRemittance(
        {
          paymentReference: 'BT-ASSIST2',
          allowSyntheticClaim: true,
          claimRef: 'CLM-ASSIST2',
          lines: [
            {
              activityId: 'A1',
              code: '99213',
              netAed: 100,
              paymentAmountAed: 0,
              denialCode: 'PRCE-002',
            },
          ],
        },
        'tenant-assist2',
      );
      await expect(
        service.reviewAgentDecision(
          'CLM-ASSIST2',
          { decision: 'reject', overrideReason: 'notes only' },
          'tenant-assist2',
        ),
      ).rejects.toThrow(/reasonCategory/);

      const rejected = await service.reviewAgentDecision(
        'CLM-ASSIST2',
        {
          decision: 'override',
          reasonCategory: 'agent-gap',
          overrideReason: 'Agent missed contractual write-off',
        },
        'tenant-assist2',
      );
      expect(rejected.human_review_status).toBe('rejected');
      const after = await service.getCaseReconciliation('CLM-ASSIST2', 'tenant-assist2');
      expect(after.variance_case).toBeFalsy();
  });

  it('run() is not a stub', async () => {
    const result = await agent.run(baseInput() as unknown as Record<string, unknown>);
    expect(result.stub).toBeUndefined();
    expect(result.agentKey).toBe('reconciliation');
  });

  it('adjustmentReason without denial code classifies UNDERPAID (WP-81)', () => {
    const out = agent.evaluate(
      baseInput({
        claim: {
          claimId: 'CLM-ADJ',
          caseId: 'case-adj',
          payerId: 'INS026',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          activities: [{ activityId: 'A1', code: '99213', netAed: 100 }],
        },
        era: {
          remittanceId: 'rem-adj',
          paymentReference: 'BT-ADJ',
          dateSettlement: null,
          idPayer: 'INS026',
          parseErrors: [],
          lines: [
            {
              activityId: 'A1',
              code: '99213',
              netAed: 100,
              paymentAmountAed: 80,
              denialCodeId: null,
              adjustmentReason: 'Contractual discount',
            },
          ],
        },
      }),
    );
    expect(out.lines[0].status).toBe('UNDERPAID');
    expect(out.actions.varianceCase).toBeTruthy();
  });

  it('open investigation blocks varianceCase and denialHandoff (WP-86)', () => {
    const out = agent.evaluate(
      baseInput({
        claim: {
          claimId: 'CLM-GATE',
          caseId: 'case-gate',
          payerId: 'INS026',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          activities: [
            { activityId: 'BILLED', code: '99213', netAed: 100 },
            { activityId: 'A2', code: '99214', netAed: 200 },
          ],
        },
        era: {
          remittanceId: 'rem-gate',
          paymentReference: 'BT-GATE',
          dateSettlement: null,
          idPayer: 'INS026',
          parseErrors: [],
          lines: [
            {
              activityId: 'EXTRA',
              code: '99215',
              netAed: 50,
              paymentAmountAed: 0,
              denialCodeId: 'CO-151',
            },
            {
              activityId: 'A2',
              code: '99214',
              netAed: 200,
              paymentAmountAed: 0,
              denialCodeId: 'PRCE-002',
            },
          ],
        },
      }),
    );
    expect(out.rollup.investigationStatus).toBe(InvestigationStatus.OPEN);
    expect(out.actions.varianceCase).toBeNull();
    expect(out.actions.denialHandoff).toBeNull();
    expect(out.actions.shouldPost).toBe(false);
  });

  it('SHADOW ingest keeps decision but does not open variance or route denial', async () => {
    resolveAgentModeSpy.mockResolvedValue(AgentMode.SHADOW);
    const ingested = await service.ingestRemittance(
        {
          paymentReference: 'BT-SHADOW',
          allowSyntheticClaim: true,
          claimRef: 'CLM-SHADOW',
          lines: [
            {
              activityId: 'S1',
              code: '99213',
              netAed: 150,
              paymentAmountAed: 0,
              denialCode: 'AUTH-001',
            },
          ],
        },
        'tenant-shadow',
      );
      expect(ingested.decision).toBeTruthy();
      expect(ingested.denialRouted).toBe(false);
      const detail = await service.getCaseReconciliation('CLM-SHADOW', 'tenant-shadow');
      expect(detail.decision).toBeTruthy();
    expect(detail.variance_case).toBeFalsy();
  });

  it('worklist does not fall open across tenants', async () => {
    await service.ingestRemittance(
      {
        paymentReference: 'BT-T1',
        allowSyntheticClaim: true,
        claimRef: 'CLM-T1',
        lines: [{ activityId: 'T1', code: '99213', netAed: 10, paymentAmountAed: 10 }],
      },
      'tenant-a',
    );
    const other = await service.getRemittanceWorklist('tenant-b-other');
    expect(other.every((r: { claimId?: string }) => r.claimId !== 'CLM-T1')).toBe(true);
  });

  it('blocks Assist Accept when confidence is below floor without override category', async () => {
    resolveAgentModeSpy.mockResolvedValue(AgentMode.ASSIST);
    await service.ingestRemittance(
      {
        paymentReference: 'BT-LOWCONF',
        allowSyntheticClaim: true,
        claimRef: 'CLM-LOWCONF',
        lines: [
          {
            activityId: 'EXTRA',
            code: '99215',
            netAed: 50,
            paymentAmountAed: 0,
            denialCode: 'CO-151',
          },
          { activityId: 'A1', code: '99213', netAed: 100, paymentAmountAed: 100 },
        ],
      },
      'tenant-lowconf',
    );
    const loadRecon = (
      service as unknown as {
        loadRecon: (caseId: string, tenantId?: string) => Promise<Record<string, unknown>>;
      }
    ).loadRecon.bind(service);
    const loadSpy = jest
      .spyOn(
        service as unknown as {
          loadRecon: (caseId: string, tenantId?: string) => Promise<Record<string, unknown>>;
        },
        'loadRecon',
      )
      .mockImplementation(async (caseId: string, tenantId?: string) => ({
        ...(await loadRecon(caseId, tenantId)),
        confidence: 0.65,
      }));
    await expect(
      service.reviewAgentDecision('CLM-LOWCONF', { decision: 'accept' }, 'tenant-lowconf'),
    ).rejects.toThrow(/below 70/);
    loadSpy.mockRestore();
  });

  it('emits remittance ingested domain event on ingest', async () => {
    resolveAgentModeSpy.mockResolvedValue(AgentMode.SHADOW);
    await service.ingestRemittance(
      {
        paymentReference: 'BT-EVT',
        allowSyntheticClaim: true,
        claimRef: 'CLM-EVT',
        lines: [{ activityId: 'E1', code: '99213', netAed: 10, paymentAmountAed: 10 }],
      },
      'tenant-evt',
    );
    const events = service.getEmittedReconEvents();
    expect(events.some((e) => e.name === 'reconciliation.remittance.ingested')).toBe(true);
  });
});
