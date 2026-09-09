import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { AppealStatus } from './denials.enums';
import { DenialsService } from './denials.service';

describe('DenialsService', () => {
  let service: DenialsService;

  const denialId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const appealId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

  const baseDenial = {
    id: denialId,
    tenantId,
    caseId: null as string | null,
    claimId: 'CLM-1003',
    payerId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
    denialCodeId: 'PRCE-002',
    rootCause: 'CODE',
    evidenceTemplateId: null,
    amountAed: new Prisma.Decimal('100.00'),
    deadlineAt: null,
    winnability: null,
    status: AppealStatus.PENDING,
    appealStatusUpdatedAt: null,
    appealDraft: null,
    urgencyScore: null,
    winnabilityScore: null,
    priorityRank: null,
    valueAtStake: null,
    eclaimPayloadId: null,
    submittedAt: null,
    transactionReference: null,
    outcomeStatus: null,
    outcomeAmount: null,
    timeToResolution: null,
    impactRoi: null,
    decidedAt: null,
    fwaFlag: false,
    hicalReference: null,
    hicalFiledAt: null,
    createdBy: '',
    updatedBy: '',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    case: null,
    payer: { name: 'Daman' },
    appeals: [
      {
        id: appealId,
        tenantId,
        denialCaseId: denialId,
        status: AppealStatus.DRAFT,
        draftedBy: 'agent',
        evidence: [],
        regulatoryCitation: null,
        urgencyScore: null,
        valueScore: null,
        winnabilityScore: null,
        priorityScore: null,
        appealDraft: null,
        eclaimPayloadId: null,
        transactionReference: null,
        submittedAt: null,
        outcomeStatus: null,
        outcomeAt: null,
        recoveredAed: null,
        timeToResolution: null,
        impactRoi: null,
        createdBy: '',
        updatedBy: '',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        deletedAt: null,
      },
    ],
  };

  const prismaMock: Record<string, any> = {
    denialCase: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    appeal: {
      update: jest.fn(),
      create: jest.fn(),
    },
    denialCaseHistory: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    variance: {
      findFirst: jest.fn(),
    },
    remittance: {
      findFirst: jest.fn(),
    },
    case: {
      update: jest.fn(),
    },
    claimSubmission: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    eclaimPayload: {
      create: jest.fn().mockResolvedValue({ id: 'payload-uuid-1' }),
    },
    resubmission: {
      create: jest.fn().mockResolvedValue({ id: 'resub-uuid-1' }),
    },
    tenant: {
      findUnique: jest.fn().mockResolvedValue({ facilityLicense: 'DHA-F-MEDEXA' }),
    },
  };
  prismaMock.$transaction = jest.fn(async (fn: (tx: typeof prismaMock) => unknown) =>
    fn(prismaMock),
  );

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DenialsService,
        { provide: PrismaService, useValue: { raw: prismaMock } },
      ],
    }).compile();
    service = module.get(DenialsService);
  });

  describe('transitionState', () => {
    it('allows PENDING → WON and writes history', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.PENDING,
      });
      prismaMock.denialCaseHistory.findFirst.mockResolvedValue(null);
      prismaMock.denialCaseHistory.create.mockResolvedValue({});
      prismaMock.denialCase.update.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.WON,
      });
      prismaMock.appeal.update.mockResolvedValue({});
      prismaMock.denialCase.findUniqueOrThrow.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.WON,
      });

      const result = await service.transitionState({
        denialCaseId: denialId,
        newStatus: AppealStatus.WON,
        reason: 'payer decision',
      });

      expect(result.status).toBe(AppealStatus.WON);
      expect(prismaMock.denialCaseHistory.create).toHaveBeenCalled();
      expect(prismaMock.appeal.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: AppealStatus.WON },
        }),
      );
    });

    it('rejects invalid DRAFT → WON', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.DRAFT,
      });

      await expect(
        service.transitionState({
          denialCaseId: denialId,
          newStatus: AppealStatus.WON,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows escalate from DRAFT', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.DRAFT,
      });
      prismaMock.denialCaseHistory.findFirst.mockResolvedValue(null);
      prismaMock.denialCaseHistory.create.mockResolvedValue({});
      prismaMock.denialCase.update.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.ESCALATED,
      });
      prismaMock.appeal.update.mockResolvedValue({});
      prismaMock.denialCase.findUniqueOrThrow.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.ESCALATED,
      });

      const result = await service.transitionState({
        denialCaseId: denialId,
        newStatus: AppealStatus.ESCALATED,
        reason: 'FWA',
      });
      expect(result.status).toBe(AppealStatus.ESCALATED);
    });
  });

  describe('resolveDenial', () => {
    it('marks won and returns fe_case', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.PENDING,
      });
      prismaMock.denialCase.update.mockResolvedValue({});
      prismaMock.appeal.update.mockResolvedValue({});
      prismaMock.variance.findFirst.mockResolvedValue(null);
      prismaMock.denialCase.findUniqueOrThrow.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.WON,
        appeals: [{ ...baseDenial.appeals[0], status: AppealStatus.WON }],
      });

      const result = await service.resolveDenial({
        denialId,
        outcome: 'won',
      });

      expect(result.denial_status).toBe(AppealStatus.WON);
      expect(result.fe_case.id).toBe('APL-1003');
      expect(prismaMock.appeal.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: AppealStatus.WON,
            recoveredAed: baseDenial.amountAed,
          }),
        }),
      );
    });

    it('rejects already terminal status', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.WON,
      });

      await expect(
        service.resolveDenial({ denialId, outcome: 'lost' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('submitAppeal (WP-91 / WP-92)', () => {
    it('dispatches CODING denial as ResubmissionType.Correction', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        rootCause: 'CODING',
        denialCodeId: 'CODE-004',
        status: AppealStatus.DRAFT,
        appeals: [{ ...baseDenial.appeals[0], status: AppealStatus.DRAFT }],
      });
      prismaMock.denialCase.update.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.PENDING,
      });
      prismaMock.appeal.update.mockResolvedValue({
        ...baseDenial.appeals[0],
        status: AppealStatus.SUBMITTED,
      });

      const result = await service.submitAppeal(denialId);

      expect(result.resubmissionType).toBe('Correction');
      expect(result.status).toBe(AppealStatus.PENDING);
      expect(result.transactionReference).toBeDefined();
      expect(prismaMock.appeal.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: AppealStatus.SUBMITTED,
          }),
        }),
      );
      expect(prismaMock.denialCaseHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventType: 'SUBMISSION_DISPATCHED',
            toStatus: AppealStatus.PENDING,
          }),
        }),
      );
    });

    it('dispatches MEDICAL_NECESSITY denial as ResubmissionType.InternalComplaint', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        rootCause: 'MEDICAL_NECESSITY',
        denialCodeId: 'MNEC-002',
        status: AppealStatus.DRAFT,
        appeals: [{ ...baseDenial.appeals[0], status: AppealStatus.DRAFT }],
      });
      prismaMock.denialCase.update.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.PENDING,
      });
      prismaMock.appeal.update.mockResolvedValue({
        ...baseDenial.appeals[0],
        status: AppealStatus.SUBMITTED,
      });

      const result = await service.submitAppeal(denialId);

      expect(result.resubmissionType).toBe('InternalComplaint');
      expect(result.status).toBe(AppealStatus.PENDING);
    });

    it('respects explicit resubmissionType override in DTO', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        rootCause: 'AUTHORIZATION',
        denialCodeId: 'AUTH-001',
        status: AppealStatus.DRAFT,
        appeals: [{ ...baseDenial.appeals[0], status: AppealStatus.DRAFT }],
      });
      prismaMock.denialCase.update.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.PENDING,
      });
      prismaMock.appeal.update.mockResolvedValue({
        ...baseDenial.appeals[0],
        status: AppealStatus.SUBMITTED,
      });

      const result = await service.submitAppeal(denialId, {
        resubmissionType: 'Correction' as any,
        comment: 'Manual correction override',
      });

      expect(result.resubmissionType).toBe('Correction');
    });

    it('rejects submission when appeal is already in terminal WON or LOST status', async () => {
      prismaMock.denialCase.findFirst.mockResolvedValue({
        ...baseDenial,
        status: AppealStatus.WON,
        appeals: [{ ...baseDenial.appeals[0], status: AppealStatus.WON }],
      });

      await expect(service.submitAppeal(denialId)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});

