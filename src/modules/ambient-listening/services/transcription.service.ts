import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';
import {
  ScribeSessionStatus,
  ScribeSessionType,
} from '../ambient-listening.enums';
import { CompleteTranscriptionDto } from '../dto/complete-transcription.dto';

const STREAM_TTL_SECONDS = 3600;

/**
 * WP-28 — Live encounter transcription capture.
 * STT is stubbed (foundation); swap streamToSTT / finalizeSTT later for AWS Transcribe.
 */
@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly s3: S3ClientService,
  ) {}

  async initializeStreamingSession(params: {
    tenantId: string;
    encounterId: string;
    patientId: string;
    clinicianId: string;
    sessionType: ScribeSessionType;
  }) {
    const { tenantId, encounterId, patientId, clinicianId, sessionType } =
      params;

    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, deletedAt: null },
    });
    if (!encounter) {
      throw new NotFoundException(`Encounter ${encounterId} not found`);
    }
    if (tenantId && encounter.tenantId !== tenantId) {
      throw new BadRequestException('Encounter does not belong to tenant');
    }
    if (encounter.patientId !== patientId) {
      throw new BadRequestException(
        'patientId does not match encounter.patientId',
      );
    }

    const streamToken = randomUUID();
    const streamExpiresAt = new Date(Date.now() + STREAM_TTL_SECONDS * 1000);

    const session = await this.prisma.scribeSession.create({
      data: {
        tenantId: encounter.tenantId,
        encounterId,
        patientId,
        clinicianId,
        sessionType,
        status: ScribeSessionStatus.ACTIVE,
        streamToken,
        streamExpiresAt,
        startedAt: new Date(),
      },
    });

    this.logger.log(
      `[WP-28] Scribe session ${session.id} started for encounter=${encounterId}`,
    );

    return {
      status: ScribeSessionStatus.ACTIVE,
      data: {
        sessionId: session.id,
        streamToken,
        transcriptionEndpoint: this.getTranscriptionEndpoint(),
        expiresIn: STREAM_TTL_SECONDS,
      },
    };
  }

  /**
   * Optional chunk path for future streaming STT.
   * Foundation: acknowledge only; partial transcript not required.
   */
  async receiveAudioChunk(
    sessionId: string,
    chunkSequence: number,
    _audioBuffer?: Buffer,
  ) {
    const session = await this.requireActiveSession(sessionId);
    this.logger.debug(
      `[WP-28] Audio chunk ${chunkSequence} ack session=${session.id}`,
    );
    return { received: true as const, partialTranscript: undefined as string | undefined };
  }

  async finalizeTranscription(
    sessionId: string,
    body?: CompleteTranscriptionDto,
  ) {
    const session = await this.requireActiveSession(sessionId);

    const stt = await this.finalizeSTT(sessionId, body);
    const cleaned = this.cleanTranscript(stt.transcript);
    const audioBucketKey = await this.s3.getObjectKeyHint(
      `scribe-audio/${session.tenantId}/${session.id}`,
    );

    const updated = await this.prisma.scribeSession.update({
      where: { id: session.id },
      data: {
        transcriptRaw: stt.transcript,
        transcriptCleaned: cleaned,
        audioBucketKey,
        audioDurationSeconds: stt.duration,
        completedAt: new Date(),
        status: ScribeSessionStatus.COMPLETED,
        streamToken: null,
        streamExpiresAt: null,
      },
    });

    this.logger.log(
      `[WP-28] Transcription complete session=${sessionId} chars=${cleaned.length}`,
    );

    return {
      status: ScribeSessionStatus.COMPLETED,
      data: {
        sessionId: updated.id,
        transcriptLength: cleaned.length,
        duration: stt.duration,
        confidence: stt.confidence,
        nextStep: 'SOAP note generation in progress (WP-29)',
      },
      transcript: cleaned,
    };
  }

  async getScribeSession(sessionId: string) {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      include: {
        consultationNotes: {
          where: { deletedAt: null },
          include: { sections: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!session) {
      throw new NotFoundException(`Scribe session ${sessionId} not found`);
    }

    const note = session.consultationNotes[0] ?? null;
    return {
      data: {
        sessionId: session.id,
        encounterId: session.encounterId,
        patientId: session.patientId,
        sessionType: session.sessionType,
        status: session.status,
        transcript: session.transcriptCleaned,
        audioBucketKey: session.audioBucketKey,
        audioDurationSeconds: session.audioDurationSeconds,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        soapNote: note
          ? {
              id: note.id,
              status: note.status,
              sections: note.sections.map((s) => ({
                section: s.section,
                structured: s.structured,
              })),
              isAttested: note.status === 'SIGNED',
              signedAt: note.signedAt,
            }
          : null,
        codingSuggestions: null,
      },
    };
  }

  async getSession(sessionId: string) {
    return this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
    });
  }

  private async requireActiveSession(sessionId: string) {
    const session = await this.getSession(sessionId);
    if (!session) {
      throw new NotFoundException(`Scribe session ${sessionId} not found`);
    }
    if (session.status !== ScribeSessionStatus.ACTIVE) {
      throw new BadRequestException(
        `Session ${sessionId} is not ACTIVE (status=${session.status})`,
      );
    }
    if (session.streamExpiresAt && new Date() > session.streamExpiresAt) {
      throw new BadRequestException(`Session ${sessionId} stream token expired`);
    }
    return session;
  }

  private getTranscriptionEndpoint(): string {
    return (
      this.config.get<string>('STT_STREAM_ENDPOINT') ||
      this.config.get<string>('AWS_TRANSCRIBE_STREAM_ENDPOINT') ||
      '/api/v1/scribe/sessions/{sessionId}/chunks'
    );
  }

  /** Stub STT finalize — replace with AWS Transcribe later. */
  private async finalizeSTT(
    sessionId: string,
    body?: CompleteTranscriptionDto,
  ): Promise<{ transcript: string; duration: number; confidence: number }> {
    if (body?.transcriptOverride?.trim()) {
      return {
        transcript: body.transcriptOverride.trim(),
        duration: body.durationSeconds ?? 0,
        confidence: 1,
      };
    }
    return {
      transcript: [
        'Clinician: What brings you in today?',
        'Patient: I have had a sore throat and mild fever for three days.',
        'Clinician: Any difficulty breathing or chest pain?',
        'Patient: No, just throat pain and fatigue.',
        'Clinician: I will examine you and we may start supportive care.',
      ].join('\n'),
      duration: body?.durationSeconds ?? 120,
      confidence: 0.85,
    };
  }

  private cleanTranscript(raw: string): string {
    return raw.replace(/\s+/g, ' ').replace(/\n /g, '\n').trim();
  }
}
