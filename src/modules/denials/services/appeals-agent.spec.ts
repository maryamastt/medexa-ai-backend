import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DenialsService } from '../denials.service';
import { AppealsAgent } from './appeals-agent';

describe('AppealsAgent draftAppeal (Bedrock path)', () => {
  let agent: AppealsAgent;

  const denialId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const appealId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

  const denialRow = {
    id: denialId,
    tenantId,
    caseId: null,
    claimId: 'CLM-1003',
    payerId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
    denialCodeId: 'AUTH-001',
    rootCause: 'AUTH',
    amountAed: new Prisma.Decimal('500.00'),
    deadlineAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
    fwaFlag: false,
    status: 'DRAFT',
    case: { patient: { mrn: 'MRN-1' } },
    payer: { name: 'Daman' },
    evidenceItems: [
      {
        evidenceType: 'CLINICAL',
        sourceType: 'ENCOUNTER',
        citation: 'note',
      },
    ],
    appeals: [
      {
        id: appealId,
        tenantId,
        denialCaseId: denialId,
        status: 'DRAFT',
        draftedBy: 'agent',
        evidence: [],
        appealDraft: null,
      },
    ],
  };

  const prismaMock = {
    denialCase: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    appeal: {
      create: jest.fn(),
      update: jest.fn(),
    },
    evidenceItem: {
      createMany: jest.fn(),
    },
    appealAssignment: {
      create: jest.fn(),
    },
    recoveryCase: { create: jest.fn() },
    hicalReport: { create: jest.fn() },
  };
  const prismaServiceMock = { db: prismaMock };

  const bedrockMock = {
    invoke: jest.fn(),
  };

  const tokenization = new TokenizationService();
  const denialsServiceMock = {
    transitionState: jest.fn(),
    submitAppeal: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    prismaMock.denialCase.findFirst.mockResolvedValue(denialRow);
    prismaMock.denialCase.findUniqueOrThrow.mockResolvedValue(denialRow);
    prismaMock.denialCase.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...denialRow,
      ...data,
    }));
    prismaMock.appeal.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      ...denialRow.appeals[0],
      ...data,
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AppealsAgent,
        { provide: PrismaService, useValue: prismaServiceMock },
        { provide: TokenizationService, useValue: tokenization },
        { provide: BedrockGateway, useValue: bedrockMock },
        { provide: DenialsService, useValue: denialsServiceMock },
      ],
    }).compile();

    agent = module.get(AppealsAgent);
    await agent.load(denialId);
  });

  it('uses Bedrock text when not stub', async () => {
    bedrockMock.invoke.mockResolvedValue({
      text: 'Formal appeal letter body from Claude.',
      modelId: 'claude-sonnet',
      stub: false,
    });

    const result = await agent.draftAppeal();
    expect(result).toContain('Formal appeal letter body from Claude.');
    expect(bedrockMock.invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'REASONING',
        tokenizedPrompt: expect.stringContaining('AUTH-001'),
      }),
    );
    expect(prismaMock.appeal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          appealDraft: expect.objectContaining({
            intro: expect.stringContaining('Formal appeal'),
          }),
        }),
      }),
    );
    // DenialCase receives a JSON string
    expect(prismaMock.denialCase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          appealDraft: expect.stringContaining('Formal appeal'),
        }),
      }),
    );
    expect(result).toContain('Formal appeal');
  });

  it('falls back to template letter when Bedrock returns stub', async () => {
    bedrockMock.invoke.mockResolvedValue({
      text: '[stub] Bedrock not configured. Wire AWS credentials and model IDs.',
      modelId: 'stub',
      stub: true,
    });

    const letter = await agent.draftAppeal();
    expect(letter).toContain('To Whom It May Concern at Daman');
    expect(letter).toContain('CLM-1003');
    expect(letter).toContain('AUTH-001');
    expect(letter).toContain('Medexa Revenue Recovery Team');
  });

  it('delegates submitAppeal to DenialsService and returns transaction reference', async () => {
    denialsServiceMock.submitAppeal.mockResolvedValue({
      transactionReference: 'TXN-DISPATCH-999',
      eclaimPayloadId: 'payload-uuid-999',
      resubmissionType: 'InternalComplaint',
      status: 'PENDING',
      message: 'Appeal submitted to payer via eClaimLink XML (InternalComplaint)',
    });

    const result = await agent.submitAppeal();
    expect(denialsServiceMock.submitAppeal).toHaveBeenCalledWith(
      denialId,
      undefined,
      'AppealsAgent',
      tenantId,
    );
    expect(result.transactionReference).toBe('TXN-DISPATCH-999');
    expect(result.resubmissionType).toBe('InternalComplaint');
    expect(result.status).toBe('PENDING');
  });
});

