import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
  TranscriptionJobStatus,
} from '@aws-sdk/client-transcribe';
import { S3ClientService } from '../storage/s3.client';

export type TranscribeJobResult = {
  transcript: string;
  confidence: number;
  stub: boolean;
};

@Injectable()
export class TranscribeService {
  private readonly logger = new Logger(TranscribeService.name);
  private client: TranscribeClient | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly s3: S3ClientService,
  ) {}

  isConfigured(): boolean {
    return (
      this.s3.canUseCloudStorage() &&
      Boolean(this.config.get<string>('transcribe.dataAccessRoleArn')?.trim())
    );
  }

  async transcribeMediaFile(input: {
    sessionId: string;
    mediaUri: string;
    mediaFormat: 'webm' | 'mp4' | 'wav' | 'mp3';
  }): Promise<TranscribeJobResult | null> {
    if (!this.isConfigured()) return null;

    const bucket = this.s3.documentsBucket();
    const roleArn = this.config.get<string>('transcribe.dataAccessRoleArn')!;
    const kmsKeyId = this.config.get<string>('s3.kmsKeyId') || undefined;
    const jobName = this.jobName(input.sessionId);
    const outputKey = `scribe-transcripts/${jobName}.json`;

    await this.sdk().send(
      new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName,
        LanguageCode: 'en-US',
        MediaFormat: input.mediaFormat,
        Media: { MediaFileUri: input.mediaUri },
        OutputBucketName: bucket,
        OutputKey: outputKey,
        ...(kmsKeyId ? { OutputEncryptionKMSKeyId: kmsKeyId } : {}),
        JobExecutionSettings: {
          AllowDeferredExecution: true,
          DataAccessRoleArn: roleArn,
        },
        Settings: {
          ShowSpeakerLabels: true,
          MaxSpeakerLabels: 2,
        },
      }),
    );

    const deadline = Date.now() + this.pollTimeoutMs();
    while (Date.now() < deadline) {
      const status = await this.sdk().send(
        new GetTranscriptionJobCommand({ TranscriptionJobName: jobName }),
      );
      const job = status.TranscriptionJob;
      if (!job) break;

      if (job.TranscriptionJobStatus === TranscriptionJobStatus.COMPLETED) {
        const transcriptUri = job.Transcript?.TranscriptFileUri;
        if (!transcriptUri) {
          return { transcript: '', confidence: 0, stub: true };
        }
        return this.parseTranscriptFile(transcriptUri);
      }

      if (job.TranscriptionJobStatus === TranscriptionJobStatus.FAILED) {
        this.logger.warn(
          `[Transcribe] Job ${jobName} failed: ${job.FailureReason ?? 'unknown'}`,
        );
        return null;
      }

      await this.sleep(this.pollIntervalMs());
    }

    this.logger.warn(`[Transcribe] Job ${jobName} timed out`);
    return null;
  }

  private async parseTranscriptFile(
    transcriptUri: string,
  ): Promise<TranscribeJobResult> {
    const response = await fetch(transcriptUri);
    if (!response.ok) {
      throw new Error(`Transcript download failed (${response.status})`);
    }
    const payload: unknown = await response.json();
    const results =
      payload !== null &&
      typeof payload === 'object' &&
      'results' in payload &&
      payload.results !== null &&
      typeof payload.results === 'object'
        ? (payload.results as Record<string, unknown>)
        : null;
    const transcripts = Array.isArray(results?.transcripts)
      ? results.transcripts
      : [];
    const transcript = transcripts
      .map((entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        'transcript' in entry &&
        typeof (entry as { transcript?: unknown }).transcript === 'string'
          ? (entry as { transcript: string }).transcript
          : '',
      )
      .join('\n')
      .trim();

    const items = Array.isArray(results?.items) ? results.items : [];
    const confidences = items
      .map((item) =>
        item !== null &&
        typeof item === 'object' &&
        'alternatives' in item &&
        Array.isArray((item as { alternatives?: unknown }).alternatives)
          ? Number(
              (
                (item as { alternatives: Array<{ confidence?: string }> })
                  .alternatives[0] ?? {}
              ).confidence,
            )
          : NaN,
      )
      .filter((value) => Number.isFinite(value));
    const confidence =
      confidences.length > 0
        ? confidences.reduce((sum, value) => sum + value, 0) /
          confidences.length
        : 0.85;

    return {
      transcript: transcript || '',
      confidence,
      stub: false,
    };
  }

  private jobName(sessionId: string): string {
    return `medexa-scribe-${sessionId}`.slice(0, 200);
  }

  private pollTimeoutMs(): number {
    const configured = Number(process.env.TRANSCRIBE_JOB_TIMEOUT_MS ?? '300000');
    return Number.isFinite(configured) && configured > 0 ? configured : 300_000;
  }

  private pollIntervalMs(): number {
    const configured = Number(process.env.TRANSCRIBE_POLL_INTERVAL_MS ?? '3000');
    return Number.isFinite(configured) && configured > 0 ? configured : 3_000;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private sdk(): TranscribeClient {
    if (!this.client) {
      this.client = new TranscribeClient({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }
}
