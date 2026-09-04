import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { TerminologyMappingService } from '../../../fhir/services/terminology-mapping.service';
import {
  ConsultationNoteStatus,
  SoapNoteSection,
} from '../ambient-listening.enums';
import { CodingSuggestionService } from './coding-suggestion.service';
import { SoapGenerationService } from './soap-generation.service';

describe('CodingSuggestionService (WP-30)', () => {
  let service: CodingSuggestionService;

  const sessionId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const encounterId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const visitId = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

  const prismaMock: Record<string, any> = {
    scribeSession: { findFirst: jest.fn() },
    modelInvocationLog: { create: jest.fn() },
    agentDecision: { upsert: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn(),
  };

  const bedrockMock = { invoke: jest.fn() };
  const terminologyMock = {
    resolve: jest.fn().mockResolvedValue({
      mapped: true,
      display: 'Acute pharyngitis, unspecified',
    }),
  };
  const soapMock = { findNoteForSession: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) =>
      fn(prismaMock),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CodingSuggestionService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: TokenizationService, useClass: TokenizationService },
        { provide: BedrockGateway, useValue: bedrockMock },
        { provide: TerminologyMappingService, useValue: terminologyMock },
        { provide: SoapGenerationService, useValue: soapMock },
      ],
    }).compile();
    service = module.get(CodingSuggestionService);
  });

  function mockSession() {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      encounterId,
      sessionType: 'OUTPATIENT',
      encounter: { visitId },
    });
  }

  function mockSoap(status = ConsultationNoteStatus.DRAFT) {
    soapMock.findNoteForSession.mockResolvedValue({
      id: 'note-1',
      status,
      sections: [
        {
          section: SoapNoteSection.SUBJECTIVE,
          structured: { chiefComplaint: 'Sore throat', historyOfIllness: '3 days' },
        },
        {
          section: SoapNoteSection.ASSESSMENT,
          structured: { diagnosis: 'Pharyngitis', findings: 'Mild' },
        },
      ],
    });
  }

  it('generates template coding suggestions when Bedrock is stub', async () => {
    mockSession();
    mockSoap();
    prismaMock.modelInvocationLog.create.mockResolvedValue({ id: 'inv-1' });
    prismaMock.agentDecision.upsert.mockResolvedValue({});
    bedrockMock.invoke.mockResolvedValue({
      text: '[stub] Bedrock not configured',
      modelId: 'stub',
      stub: true,
    });

    const result = await service.generateCodingSuggestions(sessionId);

    expect(result.diagnoses.length).toBeGreaterThan(0);
    expect(result.serviceLines.length).toBeGreaterThan(0);
    expect(result.advisory).toBe(true);
    expect(result.stub).toBe(true);
    expect(result.claimsReadinessScore).toBeGreaterThan(0);
    expect(prismaMock.agentDecision.upsert).toHaveBeenCalled();
    expect(prismaMock.modelInvocationLog.create).toHaveBeenCalled();
  });

  it('uses Bedrock JSON when available', async () => {
    mockSession();
    mockSoap(ConsultationNoteStatus.SIGNED);
    prismaMock.modelInvocationLog.create.mockResolvedValue({ id: 'inv-2' });
    prismaMock.agentDecision.upsert.mockResolvedValue({});
    bedrockMock.invoke.mockResolvedValue({
      text: JSON.stringify({
        diagnoses: [
          {
            code: 'J02.9',
            codingSystem: 'ICD10CM',
            type: 'PRINCIPAL',
            confidence: 0.91,
            rationale: 'Sore throat documented',
          },
        ],
        serviceLines: [
          {
            code: '99213',
            codingSystem: 'CPT',
            quantity: 1,
            confidence: 0.88,
            rationale: 'Outpatient visit',
          },
        ],
      }),
      modelId: 'claude-sonnet',
      stub: false,
      inputTokens: 100,
      outputTokens: 50,
    });

    const result = await service.generateCodingSuggestions(sessionId);

    expect(result.stub).toBe(false);
    expect(result.diagnoses[0]?.code).toBe('J02.9');
    expect(result.serviceLines[0]?.codingSystem).toBe('CPT');
    expect(result.claimsReadinessScore).toBeGreaterThanOrEqual(65);
  });

  it('rejects when SOAP note missing', async () => {
    mockSession();
    soapMock.findNoteForSession.mockResolvedValue(null);

    await expect(service.generateCodingSuggestions(sessionId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('returns persisted suggestions with aiProvenance', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({ tenantId });
    prismaMock.agentDecision.findFirst.mockResolvedValue({
      readinessScore: 78,
      inputsRef: {
        scribeSessionId: sessionId,
        encounterId,
        diagnoses: [],
        serviceLines: [],
        claimsReadinessScore: 78,
        advisory: true,
        stub: false,
        promptVersion: 'coding-suggestion-1.0',
        generatedAt: '2026-01-01T00:00:00.000Z',
      },
      modelInvocation: {
        model: 'claude-sonnet',
        promptVersion: 'coding-suggestion-1.0',
        tokenized: true,
        guardrailAction: 'PASSED',
        latencyMs: 1200,
        inputTokens: 80,
        outputTokens: 40,
      },
    });

    const view = await service.getCodingSuggestions(sessionId);

    expect(view?.claimsReadinessScore).toBe(78);
    expect(view?.aiProvenance?.model).toBe('claude-sonnet');
    expect(view?.advisory).toBe(true);
  });
});
