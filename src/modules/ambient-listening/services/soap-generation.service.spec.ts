import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  ConsultationNoteStatus,
  SoapNoteSection,
} from '../ambient-listening.enums';
import { SoapGenerationService } from './soap-generation.service';

describe('SoapGenerationService (WP-29)', () => {
  let service: SoapGenerationService;

  const sessionId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
  const noteId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const visitId = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  const encounterId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const clinicianId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

  const prismaMock: Record<string, any> = {
    scribeSession: { findFirst: jest.fn() },
    consultationNote: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    noteSection: {
      deleteMany: jest.fn(),
      create: jest.fn(),
    },
    modelInvocationLog: { create: jest.fn() },
    outboxEvent: { create: jest.fn() },
    $transaction: jest.fn(),
  };

  const bedrockMock = { invoke: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) =>
      fn(prismaMock),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SoapGenerationService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: TokenizationService, useClass: TokenizationService },
        { provide: BedrockGateway, useValue: bedrockMock },
      ],
    }).compile();
    service = module.get(SoapGenerationService);
  });

  function mockSession() {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      encounterId,
      clinicianId,
      sessionType: 'OUTPATIENT',
      transcriptCleaned: 'Patient has sore throat and fever.',
      encounter: { visitId, id: encounterId },
    });
  }

  it('generates SOAP with Bedrock stub fallback template', async () => {
    mockSession();
    prismaMock.consultationNote.findFirst.mockResolvedValue(null);
    prismaMock.consultationNote.create.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.DRAFT,
    });
    prismaMock.noteSection.create.mockResolvedValue({});
    prismaMock.modelInvocationLog.create.mockResolvedValue({});
    bedrockMock.invoke.mockResolvedValue({
      text: '[stub] Bedrock not configured',
      modelId: 'stub',
      stub: true,
    });

    const result = await service.generateSoapNote(sessionId);

    expect(result.noteId).toBe(noteId);
    expect(result.stub).toBe(true);
    expect(prismaMock.noteSection.create).toHaveBeenCalledTimes(4);
    expect(prismaMock.modelInvocationLog.create).toHaveBeenCalled();
    expect(prismaMock.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ topic: 'scribe.note.generated' }),
      }),
    );
  });

  it('uses Bedrock JSON when not stub', async () => {
    mockSession();
    prismaMock.consultationNote.findFirst.mockResolvedValue(null);
    prismaMock.consultationNote.create.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.DRAFT,
    });
    prismaMock.noteSection.create.mockResolvedValue({});
    prismaMock.modelInvocationLog.create.mockResolvedValue({});
    bedrockMock.invoke.mockResolvedValue({
      text: JSON.stringify({
        subjective: {
          chiefComplaint: 'Fever',
          historyOfIllness: '3 days',
          pastMedicalHistory: 'None',
          medications: 'None',
          allergies: 'NKDA',
        },
        objective: {
          vitalSigns: 'Temp 38.2',
          physicalExam: 'Red throat',
          labResults: 'None',
          imaging: 'None',
        },
        assessment: { diagnosis: 'Pharyngitis', findings: 'Mild' },
        plan: {
          treatment: 'Supportive',
          followUp: '3 days',
          medications: 'Paracetamol',
        },
      }),
      modelId: 'claude-sonnet',
      stub: false,
    });

    const result = await service.generateSoapNote(sessionId);
    expect(result.stub).toBe(false);
    expect(result.noteId).toBe(noteId);
  });

  it('blocks edit when note already attested', async () => {
    prismaMock.consultationNote.findFirst.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.SIGNED,
      sections: [],
    });

    await expect(
      service.updateSoapNote(sessionId, {
        subjective: { chiefComplaint: 'x' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('attests note and sets SIGNED', async () => {
    prismaMock.consultationNote.findFirst.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.DRAFT,
      sections: [
        {
          section: SoapNoteSection.SUBJECTIVE,
          structured: { chiefComplaint: 'Fever' },
        },
      ],
      createdBy: clinicianId,
    });
    prismaMock.consultationNote.update.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.SIGNED,
      signedAt: new Date(),
    });

    const result = await service.attestSoapNote(sessionId, {
      clinicianId,
    });

    expect(result.status).toBe(ConsultationNoteStatus.SIGNED);
    expect(result.noteId).toBe(noteId);
    expect(prismaMock.consultationNote.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ConsultationNoteStatus.SIGNED,
          signedById: clinicianId,
        }),
      }),
    );
  });

  it('emits scribe.failed outbox event on recordGenerationFailure', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      encounterId,
    });
    prismaMock.outboxEvent.create.mockResolvedValue({});

    await service.recordGenerationFailure(sessionId, 'Bedrock unavailable');

    expect(prismaMock.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ topic: 'scribe.failed' }),
      }),
    );
  });

  it('stores encrypted bodyEnc for note sections', async () => {
    mockSession();
    prismaMock.consultationNote.findFirst.mockResolvedValue(null);
    prismaMock.consultationNote.create.mockResolvedValue({
      id: noteId,
      status: ConsultationNoteStatus.DRAFT,
    });
    prismaMock.noteSection.create.mockResolvedValue({});
    prismaMock.modelInvocationLog.create.mockResolvedValue({});
    prismaMock.outboxEvent.create.mockResolvedValue({});
    bedrockMock.invoke.mockResolvedValue({
      text: '[stub] Bedrock not configured',
      modelId: 'stub',
      stub: true,
    });

    await service.generateSoapNote(sessionId);

    const createCall = prismaMock.noteSection.create.mock.calls[0]?.[0] as {
      data: { bodyEnc: Uint8Array };
    };
    expect(createCall.data.bodyEnc).toBeInstanceOf(Uint8Array);
    expect(createCall.data.bodyEnc.length).toBeGreaterThan(16);
  });
});
