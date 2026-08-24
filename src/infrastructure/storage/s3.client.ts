import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/** S3 documents — clinical docs / attachments (encrypted at rest via KMS). */
@Injectable()
export class S3ClientService {
  private readonly logger = new Logger(S3ClientService.name);
  private client: S3Client | null = null;

  constructor(private readonly config: ConfigService) {}

  private bucket(): string | undefined {
    return this.config.get<string>('s3.documentsBucket') || undefined;
  }

  private sdk(): S3Client {
    if (!this.client) {
      this.client = new S3Client({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }

  async getObjectKeyHint(documentId: string): Promise<string> {
    const bucket = this.bucket() ?? 'medexa-documents';
    return `s3://${bucket}/documents/${documentId}`;
  }

  async putObject(key: string, body: Buffer | string, contentType?: string) {
    const Bucket = this.bucket();
    if (!Bucket) {
      this.logger.debug(`S3 stub putObject key=${key}`);
      return { stub: true, key };
    }
    try {
      await this.sdk().send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
      return { stub: false, key, bucket: Bucket };
    } catch (err) {
      this.logger.warn(
        `S3 PutObject failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { stub: true, error: true, key };
    }
  }

  async getObject(key: string): Promise<{ stub: boolean; body?: Buffer }> {
    const Bucket = this.bucket();
    if (!Bucket) {
      this.logger.debug(`S3 stub getObject key=${key}`);
      return { stub: true };
    }
    try {
      const out = await this.sdk().send(
        new GetObjectCommand({ Bucket, Key: key }),
      );
      const bytes = out.Body
        ? Buffer.from(await out.Body.transformToByteArray())
        : Buffer.alloc(0);
      return { stub: false, body: bytes };
    } catch (err) {
      this.logger.warn(
        `S3 GetObject failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { stub: true };
    }
  }

  getMaxDocumentBytes(): number {
    return Number(this.config.get('s3.maxDocumentBytes') ?? 10 * 1024 * 1024);
  }

  async createPresignedPut(input: {
    tenantId: string;
    encounterId: string;
    documentId: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<{
    bucket: string;
    key: string;
    uploadUrl: string;
    expiresAt: Date;
  }> {
    const bucket = this.bucket() ?? 'medexa-documents';
    const key = `tenants/${input.tenantId}/encounters/${input.encounterId}/documents/${input.documentId}/${input.filename}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    if (!this.bucket()) {
      return {
        bucket,
        key,
        uploadUrl: `https://s3.stub.local/${bucket}/${key}`,
        expiresAt,
      };
    }
    try {
      const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
      const uploadUrl = await getSignedUrl(
        this.sdk(),
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentType: input.contentType,
          ContentLength: input.sizeBytes,
        }),
        { expiresIn: 900 },
      );
      return { bucket, key, uploadUrl, expiresAt };
    } catch (err) {
      this.logger.warn(
        `S3 presign failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        bucket,
        key,
        uploadUrl: `https://s3.stub.local/${bucket}/${key}`,
        expiresAt,
      };
    }
  }
}
