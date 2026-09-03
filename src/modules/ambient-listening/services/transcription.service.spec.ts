import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EligibilityOutcome } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TranscribeService } from '../../../infrastructure/transcribe/transcribe.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';
import { ScribeLocale, ScribeSessionStatus, ScribeSessionType } from '../ambient-listening.enums';
import { ScribeAudioService } from './scribe-audio.service';
import { SoapGenerationService } from './soap-generation.service';
import { CodingSuggestionService } from './coding-suggestion.service';
import { TranscriptionService } from './transcription.service';

describe('TranscriptionService (WP-28)', () => {
  let service: TranscriptionService;

  const consentReference = 'consent-ref-wp28';

  const encounterId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const patientId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const clinicianId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const sessionId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

  const prismaMock: Record<string, any> = {
    encounter: { findFirst: jest.fn() },
    scribeSession: {
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
  };

  const s3Mock = {
    getObjectKeyHint: jest
      .fn<() => Promise<string>>()
      .mockResolvedValue('s3://bucket/scribe-audio/x'),
  };

  const scribeAudioMock = {
    storeChunk: jest.fn<() => Promise<void>>(),
    assembleRecording: jest.fn<
      () => Promise<{
        buffer: Buffer;
        contentType: string;
        mediaFormat: string;
        s3Uri: string | null;
        s3Key: string;
      } | null>
    >(),
    clearSession: jest.fn<() => void>(),
  };

  const transcribeMock = {
    isConfigured: jest.fn<() => boolean>().mockReturnValue(false),
    transcribeMediaFile: jest.fn<
      () => Promise<{
        transcript: string;
        confidence: number;
        stub: boolean;
      } | null>
    >(),
  };

  const soapMock = {
    getSoapNotePresentation: jest.fn<() => Promise<null>>().mockResolvedValue(null),
    getAiProvenance: jest.fn<() => Promise<null>>().mockResolvedValue(null),
  };

  const codingMock = {
    getCodingSuggestions: jest.fn<() => Promise<null>>().mockResolvedValue(null),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TranscriptionService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: ConfigService, useValue: { get: (key: string) => (key === 'API_PUBLIC_BASE_URL' ? 'https://api.example.com' : undefined) } },
        { provide: S3ClientService, useValue: s3Mock },
        { provide: ScribeAudioService, useValue: scribeAudioMock },
        { provide: TranscribeService, useValue: transcribeMock },
        { provide: SoapGenerationService, useValue: soapMock },
        { provide: CodingSuggestionService, useValue: codingMock },
      ],
    }).compile();
    service = module.get(TranscriptionService);
  });

  it('starts a scribe session when encounter/patient match and guards pass', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId,
      attestedAt: null,
      visit: { eligibilityState: EligibilityOutcome.Eligible },
    });
    prismaMock.scribeSession.findFirst.mockResolvedValue(null);
    prismaMock.scribeSession.create.mockResolvedValue({
      id: sessionId,
      tenantId,
      encounterId,
    });

    const result = await service.initializeStreamingSession({
      tenantId,
      encounterId,
      patientId,
      clinicianId,
      sessionType: ScribeSessionType.OUTPATIENT,
      consentReference,
      locale: ScribeLocale.EN,
    });

    expect(result.sessionId).toBe(sessionId);
    expect(result.streamToken).toBeTruthy();
    expect(result.streamUrl).toContain(sessionId);
    expect(result.locale).toBe(ScribeLocale.EN);
    expect(result.expiresAt).toBeTruthy();
  });

  it('rejects start without consent reference', async () => {
    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
        consentReference: '',
        locale: ScribeLocale.EN,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects attested encounters', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId,
      attestedAt: new Date(),
      visit: { eligibilityState: EligibilityOutcome.Eligible },
    });

    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
        consentReference,
        locale: ScribeLocale.EN,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when visit eligibility is not passing', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId,
      attestedAt: null,
      visit: { eligibilityState: EligibilityOutcome.Pending },
    });

    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
        consentReference,
        locale: ScribeLocale.EN,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects concurrent ACTIVE session', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId,
      attestedAt: null,
      visit: { eligibilityState: EligibilityOutcome.Eligible },
    });
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: 'other-session',
      status: ScribeSessionStatus.ACTIVE,
    });

    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
        consentReference,
        locale: ScribeLocale.EN,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects patient mismatch', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId: '99999999-9999-9999-9999-999999999999',
      attestedAt: null,
      visit: { eligibilityState: EligibilityOutcome.Eligible },
    });

    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
        consentReference,
        locale: ScribeLocale.EN,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores audio chunks through ScribeAudioService', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      status: ScribeSessionStatus.ACTIVE,
      streamExpiresAt: new Date(Date.now() + 60_000),
      streamToken: 'token',
    });

    await service.receiveAudioChunk(
      sessionId,
      1,
      Buffer.from('audio'),
      'audio/webm',
      'token',
    );

    expect(scribeAudioMock.storeChunk).toHaveBeenCalledWith(
      sessionId,
      tenantId,
      1,
      expect.any(Buffer),
      'audio/webm',
    );
  });

  it('finalizes with transcript override and clears buffered audio', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      status: ScribeSessionStatus.ACTIVE,
      streamExpiresAt: new Date(Date.now() + 60_000),
    });
    scribeAudioMock.assembleRecording.mockResolvedValue(null);
    prismaMock.scribeSession.update.mockResolvedValue({
      id: sessionId,
      status: ScribeSessionStatus.COMPLETED,
    });

    const result = await service.finalizeTranscription(sessionId, {
      transcriptOverride: 'Patient has fever.',
      durationSeconds: 30,
    });

    expect(result.status).toBe(ScribeSessionStatus.COMPLETED);
    expect(result.transcript).toBe('Patient has fever.');
    expect(scribeAudioMock.clearSession).toHaveBeenCalledWith(sessionId);
  });

  it('uses Amazon Transcribe when audio is stored in S3', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      status: ScribeSessionStatus.ACTIVE,
      streamExpiresAt: new Date(Date.now() + 60_000),
    });
    scribeAudioMock.assembleRecording.mockResolvedValue({
      buffer: Buffer.from('audio'),
      contentType: 'audio/webm',
      mediaFormat: 'webm',
      s3Uri: 's3://bucket/scribe-audio/tenant/session/recording.webm',
      s3Key: 'scribe-audio/tenant/session/recording.webm',
    });
    transcribeMock.isConfigured.mockReturnValue(true);
    transcribeMock.transcribeMediaFile.mockResolvedValue({
      transcript: 'Patient reports sore throat.',
      confidence: 0.91,
      stub: false,
    });
    prismaMock.scribeSession.update.mockResolvedValue({
      id: sessionId,
      status: ScribeSessionStatus.COMPLETED,
    });

    const result = await service.finalizeTranscription(sessionId, {
      durationSeconds: 45,
    });

    expect(transcribeMock.transcribeMediaFile).toHaveBeenCalledWith(
      expect.objectContaining({ locale: ScribeLocale.EN }),
    );
    expect(result.transcript).toBe('Patient reports sore throat.');
    expect(result.data.transcribed).toBe(true);
    expect(result.data.audioStored).toBe(true);
  });

  it('rejects finalize when session missing', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue(null);
    await expect(service.finalizeTranscription(sessionId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
