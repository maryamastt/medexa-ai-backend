import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';
import { ScribeSessionStatus, ScribeSessionType } from '../ambient-listening.enums';
import { TranscriptionService } from './transcription.service';

describe('TranscriptionService (WP-28)', () => {
  let service: TranscriptionService;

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
    getObjectKeyHint: jest.fn().mockResolvedValue('s3://bucket/scribe-audio/x'),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TranscriptionService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: S3ClientService, useValue: s3Mock },
      ],
    }).compile();
    service = module.get(TranscriptionService);
  });

  it('starts a scribe session when encounter/patient match', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId,
      visitId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
    });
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
    });

    expect(result.status).toBe(ScribeSessionStatus.ACTIVE);
    expect(result.data.sessionId).toBe(sessionId);
    expect(result.data.streamToken).toBeTruthy();
    expect(result.data.expiresIn).toBe(3600);
  });

  it('rejects patient mismatch', async () => {
    prismaMock.encounter.findFirst.mockResolvedValue({
      id: encounterId,
      tenantId,
      patientId: '99999999-9999-9999-9999-999999999999',
    });

    await expect(
      service.initializeStreamingSession({
        tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType: ScribeSessionType.OUTPATIENT,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('finalizes with stub transcript and marks COMPLETED', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue({
      id: sessionId,
      tenantId,
      status: ScribeSessionStatus.ACTIVE,
      streamExpiresAt: new Date(Date.now() + 60_000),
    });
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
    expect(prismaMock.scribeSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: ScribeSessionStatus.COMPLETED,
          transcriptCleaned: 'Patient has fever.',
        }),
      }),
    );
  });

  it('rejects finalize when session missing', async () => {
    prismaMock.scribeSession.findFirst.mockResolvedValue(null);
    await expect(service.finalizeTranscription(sessionId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
