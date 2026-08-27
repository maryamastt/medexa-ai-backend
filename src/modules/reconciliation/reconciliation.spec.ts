import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  InvestigationStatus,
  PaymentStatus,
  ReconExceptionKind,
  ReconStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from './enums';
import { ReconciliationModule } from './reconciliation.module';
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

  beforeAll(async () => {
    // Runtime AppModule provides global ConfigModule; PrismaService needs ConfigService.
    module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), ReconciliationModule],
    }).compile();

    scoringService = module.get<AppealScoringService>(AppealScoringService);
    matchingService = module.get<LineMatchingService>(LineMatchingService);
    classificationService = module.get<LineClassificationService>(LineClassificationService);
    rollupService = module.get<RollupService>(RollupService);
    exceptionGate = module.get<ExceptionGateService>(ExceptionGateService);
    paymentPosting = module.get<PaymentPostingService>(PaymentPostingService);
    varianceService = module.get<VarianceService>(VarianceService);
    agent = module.get<ReconciliationAgent>(ReconciliationAgent);
    reconService = module.get<ReconciliationService>(ReconciliationService);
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

      // Urgency = ((30 - 15) / 30) * 100 = 50.0
      // Value = (5000 / 10000) * 100 = 50.0
      // Winnability = 80.0
      // Total = 0.5*50 + 0.3*50 + 0.2*80 = 25 + 15 + 16 = 56.0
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
            netAed: 300,
            paymentAmountAed: 300,
            varianceAed: 0,
            status: RemitLineStatus.UNMATCHED,
            createdAt: new Date(),
          },
        ],
        serviceLines: [
          {
            id: 'sline-1',
            caseId: 'case-1',
            activityId: '77112',
            code: '99213',
            netAed: 300,
          },
        ],
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      });

      expect(matched.matchedCount).toBe(1);
      expect(matched.matchedLines[0].serviceLineId).toBe('sline-1');

      const classified = classificationService.classifyLines({
        lines: matched.matchedLines,
      });
      expect(classified.classifiedLines[0].status).toBe(RemitLineStatus.MATCHED);

      const rollup = rollupService.calculateRollup({
        reconciliation: {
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
        },
        lines: classified.classifiedLines,
      });

      expect(rollup.status).toBe(ReconStatus.MATCHED);
      expect(rollup.billedAed).toBe(300);
      expect(rollup.paidAed).toBe(300);
      expect(rollup.varianceAed).toBe(0);

      const postResult = paymentPosting.postPayment({
        reconciliation: {
          id: 'recon-1',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          claimId: 'CLM-1001',
          payerId: 'INS026',
          billedAed: 300,
          paidAed: 300,
          varianceAed: 0,
          status: ReconStatus.MATCHED,
          investigationStatus: InvestigationStatus.NONE,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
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

      const classified = classificationService.classifyLines({
        lines: [remitLine],
      });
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
        activityId: '99999', // Extra activity not on submitted claim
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
      });

      expect(exceptions.totalOpenCount).toBe(1);
      expect(exceptions.investigationStatus).toBe(InvestigationStatus.OPEN);
      expect(exceptions.newExceptions[0].kind).toBe(ReconExceptionKind.EXTRA_REMIT_LINE);

      // Verify Hard Gate Blocks Payment Posting
      recon.investigationStatus = InvestigationStatus.OPEN;
      expect(() => {
        paymentPosting.postPayment({
          reconciliation: recon,
          caseRef: {
            id: 'case-4',
            caseRef: 'CLM-1004',
            tenantId: 'tenant-1',
            payerId: 'INS026',
            paymentStatus: PaymentStatus.NOT_DUE,
            status: 'PENDING',
            submissionStatus: SubmissionStatus.ACKNOWLEDGED,
          },
        });
      }).toThrow('Action blocked by WP-86 Investigation Gate');
    });
  });

  describe('Scenario 5: Agreed Contractual Write-Off (CLM-1005)', () => {
    it('opens Investigating variance, excludes from appeal routing ($0 recovery)', () => {
      const remitLine = {
        id: 'l5',
        tenantId: 'tenant-1',
        remittanceId: 'remit-5',
        activityId: '77115',
        code: '99213',
        netAed: 100,
        paymentAmountAed: 80,
        varianceAed: 20,
        denialCodeId: 'CO-45', // Contractual write-off
        adjustmentReason: 'contractual_obligation',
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

      expect(flagResult.variance.status).toBe(VarianceStatus.INVESTIGATING);
      expect(flagResult.variance.reasonCode).toBe(VarianceReasonCode.CONTRACTUAL_WRITE_OFF);
      expect(flagResult.variance.routedToAppeal).toBe(false);
      expect(flagResult.appealHandoff).toBeNull();
    });
  });

  describe('WP-79 ingest through WP-82 rollup', () => {
    it('parses header + lines, matches by activity ID, classifies, and rolls up variance = billed − paid', async () => {
      const ingested = await reconService.ingestRemittance(
        {
          paymentReference: 'BT-WP79',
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
      const lines = detail.lines as Array<{ activity_id: string; variance: number; denial_code: string; line_status: string }>;
      const a1 = lines.find((l) => l.activity_id === 'A1');
      const a2 = lines.find((l) => l.activity_id === 'A2');
      expect(a1?.variance).toBe(0);
      expect(a1?.line_status).toBe(RemitLineStatus.MATCHED);
      expect(a2?.variance).toBe(210);
      expect(a2?.denial_code).toBe('CO-151');
      expect(a2?.line_status).toBe(RemitLineStatus.UNDERPAID);
    });

    it('quarantines malformed lines instead of dropping the ERA', async () => {
      const ingested = await reconService.ingestRemittance(
        {
          paymentReference: 'BT-BAD',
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
      await reconService.flagVariance('CLM-DUP', { reasonCode: VarianceReasonCode.GENUINE_UNDERPAYMENT }, 'tenant-1');
      await expect(
        reconService.flagVariance('CLM-DUP', { reasonCode: VarianceReasonCode.PAYER_ERROR }, 'tenant-1'),
      ).rejects.toThrow(/already has an open investigating variance/);
    });

    it('blocks posting while unmatched exceptions are open', async () => {
      await reconService.ingestRemittance(
        {
          paymentReference: 'BT-EX',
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
  });
});
