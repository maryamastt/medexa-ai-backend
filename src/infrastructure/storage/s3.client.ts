import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/** S3 documents — clinical docs / attachments (encrypted at rest via KMS). */
@Injectable()
export class S3ClientService {
  private readonly logger = new Logger(S3ClientService.name);
  private client: S3Client | null = null;

  constructor(private readonly config: ConfigService) {}

  private bucket(): string | undefined {
    return this.config.get<string>('s3.documentsBucket') || undefined;
  }

  documentsBucket(): string | undefined {
    return this.bucket();
  }

  canUseCloudStorage(): boolean {
    return Boolean(this.bucket()) && !this.useLocalUpload();
  }

  buildS3Uri(bucket: string, key: string): string {
    return `s3://${bucket}/${key}`;
  }

  async listObjectKeys(prefix: string): Promise<string[]> {
    const Bucket = this.bucket();
    if (!Bucket) return [];
    try {
      const keys: string[] = [];
      let continuationToken: string | undefined;
      do {
        const response = await this.sdk().send(
          new ListObjectsV2Command({
            Bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
        );
        for (const object of response.Contents ?? []) {
          if (object.Key) keys.push(object.Key);
        }
        continuationToken = response.IsTruncated
          ? response.NextContinuationToken
          : undefined;
      } while (continuationToken);
      return keys;
    } catch (err) {
      this.logger.warn(
        `S3 ListObjects failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private sdk(): S3Client {
    if (!this.client) {
      const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
      const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
      const isProduction = this.config.get<string>('nodeEnv') === 'production';
      this.client = new S3Client({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
        credentials:
          accessKeyId && secretAccessKey
            ? { accessKeyId, secretAccessKey }
            : isProduction
              ? undefined
              : {
                  accessKeyId: 'medexa-local',
                  secretAccessKey: 'medexa-local-secret',
                },
      });
    }
    return this.client;
  }

  getMaxDocumentBytes(): number {
    return this.config.get<number>('s3.maxDocumentBytes') ?? 25 * 1024 * 1024;
  }

  /**
   * Local/dev without real AWS credentials: Nest hosts the PUT target so FE
   * workflows can upload + scan without S3/MinIO.
   */
  useLocalUpload(): boolean {
    if (this.config.get<string>('nodeEnv') === 'production') return false;
    const flag = (process.env.S3_LOCAL_UPLOAD || '').toLowerCase();
    if (flag === '1' || flag === 'true' || flag === 'yes') return true;
    if (flag === '0' || flag === 'false' || flag === 'no') return false;
    const hasAws =
      Boolean(process.env.AWS_ACCESS_KEY_ID?.trim()) &&
      Boolean(process.env.AWS_SECRET_ACCESS_KEY?.trim());
    return !hasAws || !this.bucket();
  }

  private publicApiBase(): string {
    const fromEnv =
      process.env.PUBLIC_API_BASE_URL?.replace(/\/+$/, '') ||
      process.env.API_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    if (fromEnv) return fromEnv;
    const port =
      this.config.get<number>('port') ??
      this.config.get<number>('PORT') ??
      Number(process.env.PORT || 3000);
    const prefix = (process.env.API_PREFIX || 'api/v1').replace(/^\/+|\/+$/g, '');
    return `http://localhost:${port}/${prefix}`;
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
    const expiresIn =
      this.config.get<number>('s3.uploadUrlExpiresSeconds') ?? 900;

    if (this.useLocalUpload()) {
      this.logger.warn(
        `S3 local upload mode — returning Nest PUT URL for document ${input.documentId}`,
      );
      const uploadUrl = `${this.publicApiBase()}/encounters/${input.encounterId}/documents/${input.documentId}/content`;
      return {
        bucket: 'local-dev',
        key,
        uploadUrl,
        expiresAt: new Date(Date.now() + expiresIn * 1000),
      };
    }

    const kmsKeyId = this.config.get<string>('s3.kmsKeyId') || undefined;
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: input.contentType,
      ContentLength: input.sizeBytes,
      ServerSideEncryption: kmsKeyId ? 'aws:kms' : undefined,
      SSEKMSKeyId: kmsKeyId,
    });
    const uploadUrl = await getSignedUrl(this.sdk(), command, { expiresIn });
    return {
      bucket,
      key,
      uploadUrl,
      expiresAt: new Date(Date.now() + expiresIn * 1000),
    };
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
      const kmsKeyId = this.config.get<string>('s3.kmsKeyId') || undefined;
      const result = await this.sdk().send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ServerSideEncryption: kmsKeyId ? 'aws:kms' : undefined,
          SSEKMSKeyId: kmsKeyId,
        }),
      );
      return { stub: false, key, bucket: Bucket, etag: result.ETag };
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
}
