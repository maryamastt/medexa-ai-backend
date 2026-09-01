import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DenialsService } from '../denials/denials.service';
import {
  InvestigationStatus,
  PaymentStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  ReconStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from './enums';
import { ReconExceptionEntity } from './entities/reconciliation.types';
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
import { AgentMode } from '../../common/enums';

describe('Payment Reconciliation Engine (WP-79 – WP-86)', () => {
  let module: TestingModule;
  let scoringService: AppealScoringService;
  let matchingService: LineMatchingService;
  let classificationService: LineClassificationService;
  let rollupService: RollupService;
  let exceptionGate: ExceptionGateService;
  let paymentPosting: PaymentPostingService;
  let varianceService: VarianceService;
  let agent: ReconciliationAgent;
  let reconService: ReconciliationService;
  let graduation: GraduationService;
  let resolveAgentModeSpy: jest.SpyInstance;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true })],
      providers: [
        ReconciliationService,
        ReconciliationAgent,
        RemittanceIngestService,
        LineMatchingService,
        LineClassificationService,
        RollupService,
        ExceptionGateService,
        PaymentPostingService,
        VarianceService,
        AppealScoringService,
        {
          provide: DenialsService,
          useValue: {
            ingestReconHandoff: jest.fn(async (input: Record<string, unknown>) => ({
              id: '22222222-2222-4222-8222-222222222222',
              denial_id: input.varianceId ?? 'v',
              denial_number: 'APL-MOCK',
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
              throw new Error('no db');
            }),
            upsertDenial: jest.fn(async (i: Record<string, unknown>) => i),
          },
        },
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
            getTenantReconMateriality: async () => 5,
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
        GraduationService,
      ],
    }).compile();

    scoringService = module.get(AppealScoringService);
    matchingService = module.get(LineMatchingService);
    classificationService = module.get(LineClassificationService);
    rollupService = module.get(RollupService);
    exceptionGate = module.get(ExceptionGateService);
    paymentPosting = module.get(PaymentPostingService);
    varianceService = module.get(VarianceService);
    agent = module.get(ReconciliationAgent);
    reconService = module.get(ReconciliationService);
    graduation = module.get(GraduationService);
    resolveAgentModeSpy = jest
      .spyOn(graduation, 'resolveAgentMode')
      .mockResolvedValue(AgentMode.AUTONOMOUS);
  });

  afterAll(() => {
    resolveAgentModeSpy.mockRestore();
  });

  describe('Appeal Priority Scoring (WP-91 / §5.9)', () => {
    it('calculates exact contract formula: 0.5*Urgency + 0.3*Value + 0.2*Winnability', () => {
      const score = scoringService.calculateScore({
        amountAed: 5000,
        daysRemaining: 15,
        windowDays: 30,
        payerApprovalRate: 80.0,
        valueCeilingAed: 10000,
      });
      expect(score.urgency).toBe(50);
      expect(score.value).toBe(50);
      expect(score.winnability).toBe(80);
      expect(score.total).toBe(56);
    });
  });

  describe('Scenario 1: Clean Full Payment Match (CLM-1001)', () => {
    it('correlates 100% matched activities, sets Rollup=Matched, Variance=0, and posts payment as PAID', () => {
      const matched = matchingService.matchLines({
        remitLines: [
          {
            id: 'l1',
            tenantId: 'tenant-1',
            remittanceId: 'remit-1',
            activityId: '77112',
            code: '99213',
            netAed: 350,
            paymentAmountAed: 350,
            varianceAed: 0,
            status: RemitLineStatus.UNMATCHED,
            createdAt: new Date(),
          },
        ],
        serviceLines: [
          { id: 'sline-1', caseId: 'case-1', activityId: '77112', code: '99213', netAed: 350 },
        ],
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      });
      expect(matched.matchedCount).toBe(1);

      const classified = classificationService.classifyLines({ lines: matched.matchedLines });
      expect(classified.classifiedLines[0].status).toBe(RemitLineStatus.MATCHED);

      const recon = {
        id: 'recon-1',
        tenantId: 'tenant-1',
        caseId: 'case-1',
        claimId: 'CLM-1001',
        payerId: 'INS026',
        billedAed: 0,
        paidAed: 0,
        varianceAed: 0,
        status: ReconStatus.UNMATCHED,
        investigationStatus: InvestigationStatus.NONE,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const rollup = rollupService.calculateRollup({
        reconciliation: recon,
        lines: classified.classifiedLines,
      });
      expect(rollup.status).toBe(ReconStatus.MATCHED);
      expect(rollup.varianceAed).toBe(0);

      const postResult = paymentPosting.postPayment({
        reconciliation: { ...recon, ...rollup, investigationStatus: InvestigationStatus.NONE },
        caseRef: {
          id: 'case-1',
          caseRef: 'CLM-1001',
          tenantId: 'tenant-1',
          payerId: 'INS026',
          paymentStatus: PaymentStatus.NOT_DUE,
          status: 'PENDING',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
        },
      });
      expect(postResult.newPaymentStatus).toBe(PaymentStatus.PAID);
      expect(postResult.alreadyPosted).toBe(false);
    });
  });

  describe('Scenario 2: Underpaid with DHA Denial Code (CLM-1002)', () => {
    it('classifies as Underpaid and auto-seeds DenialCase & Appeal with priority scoring', () => {
      const remitLine = {
        id: 'l2',
        tenantId: 'tenant-1',
        remittanceId: 'remit-2',
        activityId: '77113',
        code: '99214',
        netAed: 210,
        paymentAmountAed: 0,
        varianceAed: 210,
        denialCodeId: 'PRCE-002',
        adjustmentReason: 'Price schedule exceedance',
        serviceLineId: 'sline-2',
        status: RemitLineStatus.UNMATCHED,
        createdAt: new Date(),
      };

      const classified = classificationService.classifyLines({ lines: [remitLine] });
      expect(classified.classifiedLines[0].status).toBe(RemitLineStatus.UNDERPAID);

      const recon = {
        id: 'recon-2',
        tenantId: 'tenant-1',
        caseId: 'case-2',
        claimId: 'CLM-1002',
        payerId: 'INS026',
        billedAed: 210,
        paidAed: 0,
        varianceAed: 210,
        status: ReconStatus.UNDERPAID,
        investigationStatus: InvestigationStatus.NONE,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const flagResult = varianceService.flagVariance({
        reconciliation: recon,
        remitLines: classified.classifiedLines,
        caseRef: {
          id: 'case-2',
          caseRef: 'CLM-1002',
          tenantId: 'tenant-1',
          payerId: 'INS026',
          paymentStatus: PaymentStatus.NOT_DUE,
          status: 'PENDING',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
        },
      });

      expect(flagResult.variance.amountAed).toBe(210);
      expect(flagResult.variance.routedToAppeal).toBe(true);
      expect(flagResult.appealHandoff).toBeDefined();
      expect(flagResult.appealHandoff?.priorityScore.total).toBeGreaterThan(0);
      expect(flagResult.updatedCase.paymentStatus).toBe(PaymentStatus.DENIED);
    });
  });

  describe('Scenario 4: Unmatched Extra Line & WP-86 Hard Gate (CLM-1004)', () => {
    it('detects ExtraRemitLine, opens investigation gate, and blocks payment posting', () => {
      const extraLine = {
        id: 'l4',
        tenantId: 'tenant-1',
        remittanceId: 'remit-4',
        activityId: '99999',
        code: '99215',
        netAed: 400,
        paymentAmountAed: 0,
        varianceAed: 400,
        status: RemitLineStatus.UNMATCHED,
        serviceLineId: null,
        createdAt: new Date(),
      };

      const recon = {
        id: 'recon-4',
        tenantId: 'tenant-1',
        caseId: 'case-4',
        claimId: 'CLM-1004',
        payerId: 'INS026',
        billedAed: 400,
        paidAed: 0,
        varianceAed: 400,
        status: ReconStatus.UNMATCHED,
        investigationStatus: InvestigationStatus.NONE,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const exceptions = exceptionGate.scanExceptions({
        reconciliation: recon,
        remitLines: [extraLine],
        submittedServiceLines: [],
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      });
      expect(exceptions.newExceptions.some((e) => e.kind === ReconExceptionKind.EXTRA_REMIT_LINE)).toBe(
        true,
      );
      expect(exceptions.investigationStatus).toBe(InvestigationStatus.OPEN);

      expect(() =>
        paymentPosting.postPayment({
          reconciliation: {
            ...recon,
            investigationStatus: InvestigationStatus.OPEN,
          },
          caseRef: {
            id: 'case-4',
            caseRef: 'CLM-1004',
            tenantId: 'tenant-1',
            payerId: 'INS026',
            paymentStatus: PaymentStatus.NOT_DUE,
            status: 'PENDING',
            submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          },
        }),
      ).toThrow('Action blocked by WP-86 Investigation Gate');
    });
  });

  describe('Contractual write-off does not route appeal', () => {
    it('flags variance without appeal handoff', () => {
      const remitLine = {
        id: 'l5',
        tenantId: 'tenant-1',
        remittanceId: 'remit-5',
        activityId: '77115',
        code: '99213',
        netAed: 100,
        paymentAmountAed: 80,
        varianceAed: 20,
        serviceLineId: 'sline-5',
        status: RemitLineStatus.UNDERPAID,
        createdAt: new Date(),
      };
      const recon = {
        id: 'recon-5',
        tenantId: 'tenant-1',
        caseId: 'case-5',
        claimId: 'CLM-1005',
        payerId: 'INS026',
        billedAed: 100,
        paidAed: 80,
        varianceAed: 20,
        status: ReconStatus.UNDERPAID,
        investigationStatus: InvestigationStatus.NONE,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const flagResult = varianceService.flagVariance({
        reconciliation: recon,
        remitLines: [remitLine],
        caseRef: {
          id: 'case-5',
          caseRef: 'CLM-1005',
          tenantId: 'tenant-1',
          payerId: 'INS026',
          paymentStatus: PaymentStatus.NOT_DUE,
          status: 'PENDING',
          submissionStatus: SubmissionStatus.ACKNOWLEDGED,
        },
        reasonCode: VarianceReasonCode.CONTRACTUAL_WRITE_OFF,
      });
      expect(flagResult.variance.routedToAppeal).toBe(false);
      expect(flagResult.appealHandoff).toBeNull();
    });
  });

  describe('WP-79 ingest through WP-82 rollup', () => {
    it('parses header + lines, matches by activity ID, classifies, and rolls up variance = billed − paid', async () => {
      const ingested = await reconService.ingestRemittance(
        {
          paymentReference: 'BT-WP79',
          allowSyntheticClaim: true,
          claimRef: 'CLM-WP79',
          dateSettlement: '2026-08-21',
          idPayer: 'INS026',
          submittedActivities: [
            { activityId: 'A1', code: '99213', netAed: 300 },
            { activityId: 'A2', code: '99214', netAed: 210 },
          ],
          lines: [
            { activityId: 'A1', code: '99213', netAed: 300, paymentAmountAed: 300 },
            { activityId: 'A2', code: '99214', netAed: 210, paymentAmountAed: 0, denialCode: 'CO-151' },
          ],
        },
        'tenant-1',
      );

      expect(ingested.lineCount).toBe(2);
      const detail = await reconService.getCaseReconciliation('CLM-WP79', 'tenant-1');
      expect(detail.billedAed).toBe(510);
      expect(detail.paidAed).toBe(300);
      expect(detail.varianceAed).toBe(210);
      expect(detail.status).toBe(ReconStatus.UNDERPAID);
      const lines = detail.lines as Array<{
        activity_id: string;
        variance: number;
        denial_code: string;
        line_status: string;
      }>;
      const a1 = lines.find((l) => l.activity_id === 'A1');
      const a2 = lines.find((l) => l.activity_id === 'A2');
      expect(a1?.variance).toBe(0);
      expect(a1?.line_status).toBe(RemitLineStatus.MATCHED);
      expect(a2?.variance).toBe(210);
      expect(a2?.denial_code).toBe('CO-151');
      expect(a2?.line_status).toBe(RemitLineStatus.UNDERPAID);
      expect(detail.variance_case).toBeTruthy();
      expect(detail.decision).toBeTruthy();
      expect(ingested.denialRouted).toBe(true);
    });

    it('quarantines malformed lines instead of dropping the ERA', async () => {
      const ingested = await reconService.ingestRemittance(
        {
          paymentReference: 'BT-BAD',
          allowSyntheticClaim: true,
          claimRef: 'CLM-BAD',
          lines: [
            { activityId: 'OK1', code: '99213', netAed: 100, paymentAmountAed: 100 },
            { activityId: '', code: '99214', netAed: 50, paymentAmountAed: 0 } as any,
          ],
        },
        'tenant-1',
      );
      expect(ingested.parseErrors?.length).toBeGreaterThan(0);
      expect(ingested.lineCount).toBe(1);
    });
  });

  describe('WP-83 / WP-84 / WP-86 gates', () => {
    it('posts once (idempotent) and rejects a duplicate open variance flag', async () => {
      await reconService.ingestRemittance(
        {
          paymentReference: 'BT-POST',
          allowSyntheticClaim: true,
          claimRef: 'CLM-POST',
          lines: [{ activityId: 'P1', code: '99213', netAed: 100, paymentAmountAed: 100 }],
        },
        'tenant-1',
      );
      const first = await reconService.postPayment('CLM-POST', { note: 'ok' }, 'tenant-1');
      const second = await reconService.postPayment('CLM-POST', { note: 'again' }, 'tenant-1');
      expect(first.postedAt).toBe(second.postedAt);
      expect(first.paymentStatus).toBe(PaymentStatus.PAID);

      await reconService.ingestRemittance(
        {
          paymentReference: 'BT-DUP',
          allowSyntheticClaim: true,
          claimRef: 'CLM-DUP',
          lines: [
            {
              activityId: 'D1',
              code: '99214',
              netAed: 200,
              paymentAmountAed: 0,
              denialCode: 'CO-151',
            },
          ],
        },
        'tenant-1',
      );
      const detail = await reconService.getCaseReconciliation('CLM-DUP', 'tenant-1');
      expect(detail.variance_case).toBeTruthy();
      await expect(
        reconService.flagVariance('CLM-DUP', { reasonCode: VarianceReasonCode.PAYER_ERROR }, 'tenant-1'),
      ).rejects.toThrow(/already has an open investigating variance/);
    });

    it('blocks posting while unmatched exceptions are open', async () => {
      await reconService.ingestRemittance(
        {
          paymentReference: 'BT-EX',
          allowSyntheticClaim: true,
          claimRef: 'CLM-EX',
          submittedActivities: [{ activityId: 'BILLED-ONLY', code: '99213', netAed: 100 }],
          lines: [{ activityId: 'ERA-EXTRA', code: '99215', netAed: 50, paymentAmountAed: 0 }],
        },
        'tenant-1',
      );
      await expect(reconService.postPayment('CLM-EX', {}, 'tenant-1')).rejects.toThrow(
        /Investigation Gate/,
      );
    });

    it('blocks recon resolve when variance was routed to denials (WP-93 boundary)', async () => {
      const ingested = await reconService.ingestRemittance(
        {
          paymentReference: 'BT-ROUTE',
          allowSyntheticClaim: true,
          claimRef: 'CLM-ROUTE',
          submittedActivities: [{ activityId: 'A1', code: '99213', netAed: 300 }],
          lines: [
            { activityId: 'A1', code: '99213', netAed: 300, paymentAmountAed: 100, denialCode: 'CO-151' },
          ],
        },
        'tenant-1',
      );
      expect(ingested.denialRouted).toBe(true);
      const detail = await reconService.getCaseReconciliation('CLM-ROUTE', 'tenant-1');
      const varianceId = detail.variance_case?.id;
      expect(varianceId).toBeTruthy();
      await expect(
        reconService.resolveVariance(
          String(varianceId),
          { resolution: VarianceStatus.RECOVERED, resolvedAed: 200 },
          'tenant-1',
        ),
      ).rejects.toThrow(/denials appeal workflow/);
    });
  });

  describe('WP-86 exception idempotency (Recon-Life)', () => {
    it('does not resurrect resolved exceptions on agent re-evaluate', () => {
      const recon = {
        id: 'recon-idem',
        tenantId: 'tenant-1',
        caseId: 'case-idem',
        claimId: 'CLM-IDEM',
        payerId: 'INS026',
        billedAed: 200,
        paidAed: 100,
        varianceAed: 100,
        status: ReconStatus.UNMATCHED,
        investigationStatus: InvestigationStatus.RESOLVED,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const remitLine = {
        id: 'l-idem',
        tenantId: 'tenant-1',
        remittanceId: 'rem-idem',
        activityId: 'EXTRA-1',
        code: '99213',
        netAed: 50,
        paymentAmountAed: 50,
        varianceAed: 0,
        serviceLineId: null,
        status: RemitLineStatus.UNMATCHED,
        createdAt: new Date(),
      };
      const resolvedExtra: ReconExceptionEntity = {
        id: 'ex-resolved',
        tenantId: 'tenant-1',
        reconciliationId: recon.id,
        kind: ReconExceptionKind.EXTRA_REMIT_LINE,
        activityId: 'EXTRA-1',
        serviceLineId: null,
        remitLineId: remitLine.id,
        status: ReconExceptionStatus.RESOLVED,
        resolutionKind: ReconExceptionResolutionKind.UNPAID_ACTIVITY,
        resolutionNotes: 'checked portal',
        resolvedById: null,
        resolvedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const scan = exceptionGate.scanExceptions({
        reconciliation: recon,
        remitLines: [remitLine],
        submittedServiceLines: [],
        existingExceptions: [resolvedExtra],
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      });

      expect(scan.newExceptions).toHaveLength(0);
      expect(scan.totalOpenCount).toBe(0);
      expect(scan.investigationStatus).toBe(InvestigationStatus.RESOLVED);
    });
  });

  describe('WP-86 gate open-exception count', () => {
    it('blocks post when openExceptionCount > 0 even if investigationStatus is not OPEN', () => {
      expect(() =>
        paymentPosting.postPayment({
          reconciliation: {
            id: 'recon-gate',
            tenantId: 'tenant-1',
            caseId: 'case-gate',
            claimId: 'CLM-GATE',
            payerId: 'INS026',
            billedAed: 100,
            paidAed: 50,
            varianceAed: 50,
            status: ReconStatus.UNMATCHED,
            investigationStatus: InvestigationStatus.RESOLVED,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          caseRef: {
            id: 'case-gate',
            caseRef: 'CLM-GATE',
            tenantId: 'tenant-1',
            payerId: 'INS026',
            paymentStatus: PaymentStatus.NOT_DUE,
            status: 'PENDING',
            submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          },
          openExceptionCount: 1,
        }),
      ).toThrow(/Investigation Gate/);
    });

    it('records audit payload when resolving the last open exception', async () => {
      resolveAgentModeSpy.mockResolvedValue(AgentMode.SHADOW);
      await reconService.ingestRemittance(
        {
          paymentReference: 'BT-EX-AUDIT',
          allowSyntheticClaim: true,
          claimRef: 'CLM-EX-AUDIT',
          submittedActivities: [{ activityId: 'OK', code: '99213', netAed: 100 }],
          lines: [
            {
              activityId: 'EXTRA-ONLY',
              code: '99215',
              netAed: 40,
              paymentAmountAed: 0,
            },
            { activityId: 'OK', code: '99213', netAed: 100, paymentAmountAed: 100 },
          ],
        },
        'tenant-ex',
      );
      const detail = await reconService.getCaseReconciliation('CLM-EX-AUDIT', 'tenant-ex');
      const exceptions = (detail.exceptions as unknown[]) ?? [];
      expect(exceptions.length).toBeGreaterThan(0);
      const open = exceptions.find(
        (e: { status: string }) => e.status === 'Open' || e.status === 'OPEN',
      );
      expect(open).toBeTruthy();
      await reconService.resolveException(
        'CLM-EX-AUDIT',
        String((open as { id: string }).id),
        { resolutionKind: ReconExceptionResolutionKind.UNPAID_ACTIVITY, notes: 'confirmed' },
        'tenant-ex',
        'investigator-1',
      );
      const events = reconService.getEmittedReconEvents();
      expect(events.some((e) => e.name === 'reconciliation.exception.resolved')).toBe(true);
      const after = await reconService.getExceptions('CLM-EX-AUDIT', 'tenant-ex');
      expect(after.every((e: { status: string }) => e.status !== 'Open')).toBe(true);
      const afterDetail = await reconService.getCaseReconciliation('CLM-EX-AUDIT', 'tenant-ex');
      expect(afterDetail.investigationStatus).toBe(InvestigationStatus.RESOLVED);
    });
  });

  it('exposes agent for smoke', () => {
    expect(agent.agentKey).toBe('reconciliation');
  });
});
