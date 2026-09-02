import { Injectable, Logger } from '@nestjs/common';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';

export type AssembledScribeAudio = {
  buffer: Buffer;
  contentType: string;
  mediaFormat: 'webm' | 'mp4' | 'wav' | 'mp3';
  s3Uri: string | null;
  s3Key: string;
};

@Injectable()
export class ScribeAudioService {
  private readonly logger = new Logger(ScribeAudioService.name);
  private readonly memoryChunks = new Map<string, Buffer[]>();

  constructor(private readonly s3: S3ClientService) {}

  async storeChunk(
    sessionId: string,
    tenantId: string,
    chunkSequence: number,
    audioBuffer: Buffer,
    contentType = 'audio/webm',
  ): Promise<void> {
    if (this.s3.canUseCloudStorage()) {
      await this.s3.putObject(
        this.chunkKey(tenantId, sessionId, chunkSequence),
        audioBuffer,
        contentType,
      );
      return;
    }

    const chunks = this.memoryChunks.get(sessionId) ?? [];
    chunks.push(audioBuffer);
    this.memoryChunks.set(sessionId, chunks);
  }

  async assembleRecording(input: {
    sessionId: string;
    tenantId: string;
    inlineAudio?: Buffer;
    contentType?: string;
  }): Promise<AssembledScribeAudio | null> {
    const contentType = input.contentType ?? 'audio/webm';
    const mediaFormat = this.mediaFormatForContentType(contentType);
    const finalKey = this.recordingKey(input.tenantId, input.sessionId);

    let buffer: Buffer | null = input.inlineAudio ?? null;
    if (!buffer) {
      buffer = await this.readCombinedChunks(
        input.sessionId,
        input.tenantId,
      );
    }
    if (!buffer || buffer.length === 0) return null;

    if (this.s3.canUseCloudStorage()) {
      const uploaded = await this.s3.putObject(finalKey, buffer, contentType);
      if (uploaded.stub || !uploaded.bucket) {
        this.logger.warn(
          `[WP-28] Failed to persist scribe audio for session=${input.sessionId}`,
        );
        return {
          buffer,
          contentType,
          mediaFormat,
          s3Uri: null,
          s3Key: finalKey,
        };
      }
      return {
        buffer,
        contentType,
        mediaFormat,
        s3Uri: this.s3.buildS3Uri(uploaded.bucket, finalKey),
        s3Key: finalKey,
      };
    }

    return {
      buffer,
      contentType,
      mediaFormat,
      s3Uri: null,
      s3Key: finalKey,
    };
  }

  clearSession(sessionId: string): void {
    this.memoryChunks.delete(sessionId);
  }

  private async readCombinedChunks(
    sessionId: string,
    tenantId: string,
  ): Promise<Buffer | null> {
    if (this.s3.canUseCloudStorage()) {
      const bucket = this.s3.documentsBucket();
      if (!bucket) return null;

      const prefix = `${this.basePrefix(tenantId, sessionId)}/chunks/`;
      const listed = await this.s3.listObjectKeys(prefix);
      if (listed.length === 0) return null;

      const parts: Buffer[] = [];
      for (const key of listed.sort()) {
        const object = await this.s3.getObject(key);
        if (object.body?.length) parts.push(object.body);
      }
      return parts.length > 0 ? Buffer.concat(parts) : null;
    }

    const memory = this.memoryChunks.get(sessionId) ?? [];
    return memory.length > 0 ? Buffer.concat(memory) : null;
  }

  private basePrefix(tenantId: string, sessionId: string): string {
    return `scribe-audio/${tenantId}/${sessionId}`;
  }

  private chunkKey(
    tenantId: string,
    sessionId: string,
    chunkSequence: number,
  ): string {
    return `${this.basePrefix(tenantId, sessionId)}/chunks/${chunkSequence}.part`;
  }

  private recordingKey(tenantId: string, sessionId: string): string {
    return `${this.basePrefix(tenantId, sessionId)}/recording.webm`;
  }

  private mediaFormatForContentType(
    contentType: string,
  ): 'webm' | 'mp4' | 'wav' | 'mp3' {
    const normalized = contentType.toLowerCase();
    if (normalized.includes('mp4')) return 'mp4';
    if (normalized.includes('wav')) return 'wav';
    if (normalized.includes('mpeg') || normalized.includes('mp3')) {
      return 'mp3';
    }
    return 'webm';
  }
}
