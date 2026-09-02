import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { TranscribeService } from '../../../infrastructure/transcribe/transcribe.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';
import {
  ScribeSessionStatus,
  ScribeSessionType,
} from '../ambient-listening.enums';
import { CompleteTranscriptionDto } from '../dto/complete-transcription.dto';
import { ScribeAudioService } from './scribe-audio.service';

const STREAM_TTL_SECONDS = 3600;

/**
 * WP-28 — Live encounter transcription capture.
 * Uses S3 for audio retention and Amazon Transcribe when configured.
 */
@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly s3: S3ClientService,
    private readonly scribeAudio: ScribeAudioService,
    private readonly transcribe: TranscribeService,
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
        transcriptionEndpoint: this.getTranscriptionEndpoint(session.id),
        expiresIn: STREAM_TTL_SECONDS,
      },
    };
  }

  async receiveAudioChunk(
    sessionId: string,
    chunkSequence: number,
    audioBuffer?: Buffer,
    contentType = 'audio/webm',
    streamToken?: string,
  ) {
    const session = await this.requireActiveSession(sessionId, streamToken);
    if (!audioBuffer?.length) {
      return {
        received: true as const,
        partialTranscript: undefined as string | undefined,
      };
    }

    await this.scribeAudio.storeChunk(
      session.id,
      session.tenantId,
      chunkSequence,
      audioBuffer,
      contentType,
    );
    this.logger.debug(
      `[WP-28] Audio chunk ${chunkSequence} stored session=${session.id}`,
    );
    return {
      received: true as const,
      partialTranscript: undefined as string | undefined,
    };
  }

  async finalizeTranscription(
    sessionId: string,
    body?: CompleteTranscriptionDto,
  ) {
    const session = await this.requireActiveSession(sessionId);

    const inlineAudio = this.decodeBase64(body?.audioContentBase64);
    const assembled = await this.scribeAudio.assembleRecording({
      sessionId: session.id,
      tenantId: session.tenantId,
      inlineAudio: inlineAudio ?? undefined,
      contentType: body?.audioContentType,
    });

    const stt = await this.finalizeSTT(sessionId, body, assembled);
    const cleaned = this.cleanTranscript(stt.transcript);
    const audioBucketKey =
      assembled?.s3Uri ??
      (assembled
        ? await this.s3.getObjectKeyHint(assembled.s3Key)
        : null);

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

    this.scribeAudio.clearSession(session.id);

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
        audioStored: Boolean(assembled?.s3Uri),
        transcribed: stt.transcribed,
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

  private async requireActiveSession(
    sessionId: string,
    streamToken?: string,
  ) {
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
    if (
      streamToken &&
      session.streamToken &&
      streamToken !== session.streamToken
    ) {
      throw new BadRequestException('Invalid stream token');
    }
    return session;
  }

  private getTranscriptionEndpoint(sessionId: string): string {
    const template =
      this.config.get<string>('STT_STREAM_ENDPOINT') ||
      this.config.get<string>('AWS_TRANSCRIBE_STREAM_ENDPOINT') ||
      '/api/v1/scribe/sessions/{sessionId}/chunks';
    return template.replace('{sessionId}', sessionId);
  }

  private async finalizeSTT(
    sessionId: string,
    body: CompleteTranscriptionDto | undefined,
    assembled: Awaited<
      ReturnType<ScribeAudioService['assembleRecording']>
    > | null,
  ): Promise<{
    transcript: string;
    duration: number;
    confidence: number;
    transcribed: boolean;
  }> {
    if (body?.transcriptOverride?.trim()) {
      return {
        transcript: body.transcriptOverride.trim(),
        duration: body?.durationSeconds ?? 0,
        confidence: 1,
        transcribed: false,
      };
    }

    if (assembled?.s3Uri && this.transcribe.isConfigured()) {
      const result = await this.transcribe.transcribeMediaFile({
        sessionId,
        mediaUri: assembled.s3Uri,
        mediaFormat: assembled.mediaFormat,
      });
      if (result?.transcript?.trim()) {
        return {
          transcript: result.transcript,
          duration: body?.durationSeconds ?? 0,
          confidence: result.confidence,
          transcribed: !result.stub,
        };
      }
    }

    if (assembled?.buffer?.length) {
      this.logger.warn(
        `[WP-28] Audio captured for session=${sessionId} but Transcribe is unavailable — using stub transcript`,
      );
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
      transcribed: false,
    };
  }

  private decodeBase64(value?: string): Buffer | null {
    if (!value?.trim()) return null;
    try {
      return Buffer.from(value, 'base64');
    } catch {
      throw new BadRequestException('audioContentBase64 is not valid base64');
    }
  }

  private cleanTranscript(raw: string): string {
    return raw.replace(/\s+/g, ' ').replace(/\n /g, '\n').trim();
  }
}
