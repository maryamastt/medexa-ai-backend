import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';

export type PresignedPutRequest = {
  tenantId: string;
  encounterId: string;
  documentId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type PresignedPutResult = {
  /** Client PUT target — never returned on GET metadata. */
  uploadUrl: string;
  expiresAt: Date;
  /** Internal only — must not leak via API serializers. */
  bucket: string;
  key: string;
  /** Headers the client should send on PUT (SSE-KMS / lock intent). */
  requiredHeaders: Record<string, string>;
};

const DEFAULT_UPLOAD_TTL_SECONDS = 15 * 60;

/**
 * S3 documents adapter — private bucket, SSE-KMS, internal keys.
 * Presign is stubbed when AWS credentials / real signer are unavailable;
 * production replaces createPresignedPut body with PutObject + getSignedUrl.
 */
@Injectable()
export class S3ClientService {
  private readonly logger = new Logger(S3ClientService.name);

  constructor(private readonly config: ConfigService) {}

  getDocumentsBucket(): string {
    return this.config.get<string>('s3.documentsBucket') ?? 'medexa-documents';
  }

  getUploadUrlExpiresSeconds(): number {
    const raw = this.config.get<number>('s3.uploadUrlExpiresSeconds');
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
    return DEFAULT_UPLOAD_TTL_SECONDS;
  }

  getMaxDocumentBytes(): number {
    const raw = this.config.get<number>('s3.maxDocumentBytes');
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
    return 25 * 1024 * 1024;
  }

  getKmsKeyId(): string | undefined {
    return this.config.get<string>('s3.kmsKeyId') ?? undefined;
  }

  /** Versioning-compatible internal key — opaque to API clients. */
  buildInternalKey(
    tenantId: string,
    encounterId: string,
    documentId: string,
    filename: string,
  ): string {
    const safe = filename.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
    return `tenants/${tenantId}/encounters/${encounterId}/documents/${documentId}/${safe}`;
  }

  /**
   * Short-lived presigned PUT. File bytes go client → S3 only (API never proxies).
   * TEMPORARY: SigV4-shaped stub URL until AWS signer is wired in this environment.
   */
  async createPresignedPut(req: PresignedPutRequest): Promise<PresignedPutResult> {
    const bucket = this.getDocumentsBucket();
    const region = this.config.get<string>('aws.region') ?? 'me-central-1';
    const key = this.buildInternalKey(
      req.tenantId,
      req.encounterId,
      req.documentId,
      req.filename,
    );
    const expiresSeconds = this.getUploadUrlExpiresSeconds();
    const expiresAt = new Date(Date.now() + expiresSeconds * 1000);
    const kmsKeyId = this.getKmsKeyId();

    const requiredHeaders: Record<string, string> = {
      'Content-Type': req.contentType,
      'x-amz-server-side-encryption': 'aws:kms',
      // Evidentiary Object Lock / WORM intent (bucket must enable Object Lock).
      'x-amz-object-lock-mode': 'GOVERNANCE',
      'x-amz-meta-medexa-document-id': req.documentId,
      'x-amz-meta-medexa-size-bytes': String(req.sizeBytes),
    };
    if (kmsKeyId) {
      requiredHeaders['x-amz-server-side-encryption-aws-kms-key-id'] = kmsKeyId;
    }

    const token = createHash('sha256')
      .update(`${key}:${expiresAt.toISOString()}:${randomBytes(8).toString('hex')}`)
      .digest('hex')
      .slice(0, 32);

    const uploadUrl =
      `https://${bucket}.s3.${region}.amazonaws.com/${encodeURIComponent(key).replace(/%2F/g, '/')}` +
      `?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
      `&X-Amz-Expires=${expiresSeconds}` +
      `&X-Amz-SignedHeaders=content-type%3Bhost%3Bx-amz-server-side-encryption` +
      `&X-Amz-Credential=STUB` +
      `&X-Amz-Signature=${token}`;

    this.logger.debug(
      `Presigned PUT document=${req.documentId} expiresIn=${expiresSeconds}s (stub signer)`,
    );

    return { uploadUrl, expiresAt, bucket, key, requiredHeaders };
  }

  /** @deprecated Prefer buildInternalKey / createPresignedPut. */
  async getObjectKeyHint(documentId: string): Promise<string> {
    const bucket = this.getDocumentsBucket();
    return `s3://${bucket}/documents/${documentId}`;
  }
}
