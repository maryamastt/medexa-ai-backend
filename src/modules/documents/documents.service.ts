import { Injectable } from '@nestjs/common';
import {
  DocumentKind,
  DocumentScanStatus,
  type SupportingDocument,
} from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { S3ClientService } from '../../infrastructure/storage/s3.client';
import {
  missingTenant,
  notFoundError,
  validationFailed,
} from '../encounters/common/api-error';
import { CreateEncounterDocumentDto } from './dto/create-document.dto';
import { DocumentScanner, MockDocumentScanner } from './ports/document-scanner';
import {
  ALLOWED_CONTENT_TYPES,
  serializeDocumentMetadata,
} from './serializers/document.serializer';

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3ClientService,
    private readonly scanner: DocumentScanner,
  ) {}

  async createUploadSlot(
    encounterId: string,
    dto: CreateEncounterDocumentDto,
    tenantId: string | undefined,
    actor: string,
  ) {
    const tid = this.requireTenant(tenantId);
    await this.assertEncounter(tid, encounterId);
    this.validateFilename(dto.filename);
    this.validateContentType(dto.contentType);
    this.validateSize(dto.sizeBytes);

    if (dto.serviceLineId) {
      await this.assertServiceLine(tid, encounterId, dto.serviceLineId);
    }

    const kind = dto.kind as DocumentKind;
    const maxBytes = this.s3.getMaxDocumentBytes();

    const row = await this.prisma.supportingDocument.create({
      data: {
        tenantId: tid,
        encounterId,
        caseId: null,
        serviceLineId: dto.serviceLineId ?? null,
        kind,
        filename: dto.filename.trim(),
        mimeType: dto.contentType.trim().toLowerCase(),
        sizeBytes: dto.sizeBytes,
        scanStatus: DocumentScanStatus.PENDING_SCAN,
        createdBy: actor,
        updatedBy: actor,
      },
    });

    const presign = await this.s3.createPresignedPut({
      tenantId: tid,
      encounterId,
      documentId: row.id,
      filename: row.filename,
      contentType: row.mimeType!,
      sizeBytes: dto.sizeBytes,
    });

    await this.prisma.supportingDocument.update({
      where: { id: row.id },
      data: {
        s3Bucket: presign.bucket,
        s3Key: presign.key,
        updatedBy: actor,
      },
    });

    return {
      documentId: row.id,
      uploadUrl: presign.uploadUrl,
      expiresAt: presign.expiresAt.toISOString(),
      maxBytes,
    };
  }

  async listForEncounter(encounterId: string, tenantId: string | undefined) {
    const tid = this.requireTenant(tenantId);
    await this.assertEncounter(tid, encounterId);

    const rows = await this.prisma.supportingDocument.findMany({
      where: { encounterId, tenantId: tid, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });

    return { data: rows.map(serializeDocumentMetadata) };
  }

  /**
   * Local/dev PUT target when S3 credentials/bucket are missing.
   * Accepts bytes (size checked against slot), then runs mock scanner → CLEAN.
   * No tenant header required (presigned-style, like S3).
   */
  async acceptLocalUpload(
    encounterId: string,
    documentId: string,
    body: Buffer,
    contentType?: string,
  ) {
    if (!this.s3.useLocalUpload()) {
      throw validationFailed(
        'Local document upload is disabled. Configure S3 or set S3_LOCAL_UPLOAD=true.',
      );
    }
    const doc = await this.prisma.supportingDocument.findFirst({
      where: { id: documentId, encounterId, deletedAt: null },
    });
    if (!doc) throw notFoundError(`Document ${documentId} not found.`);
    if (doc.sizeBytes != null && body.length !== doc.sizeBytes) {
      throw validationFailed(
        `Uploaded size ${body.length} does not match declared sizeBytes ${doc.sizeBytes}.`,
      );
    }
    if (
      contentType &&
      doc.mimeType &&
      contentType.split(';')[0].trim().toLowerCase() !==
        doc.mimeType.toLowerCase()
    ) {
      throw validationFailed(
        `Content-Type ${contentType} does not match declared mimeType ${doc.mimeType}.`,
      );
    }
    await this.prisma.supportingDocument.update({
      where: { id: documentId },
      data: {
        uploadedAt: new Date(),
        updatedBy: 'local-upload',
      },
    });
    return this.processUploadedDocument(documentId, doc.tenantId);
  }

  /**
   * Post-upload scan transition: PENDING_SCAN → CLEAN | QUARANTINED.
   * Called by mock worker / tests; production wires S3 event → SQS → this method.
   */
  async processUploadedDocument(
    documentId: string,
    tenantId: string | undefined,
  ) {
    const tid = this.requireTenant(tenantId);
    const doc = await this.prisma.supportingDocument.findFirst({
      where: { id: documentId, tenantId: tid, deletedAt: null },
    });
    if (!doc) throw notFoundError(`Document ${documentId} not found.`);
    if (doc.scanStatus !== DocumentScanStatus.PENDING_SCAN) {
      return serializeDocumentMetadata(doc);
    }
    if (!doc.s3Key || doc.sizeBytes == null || !doc.mimeType) {
      throw validationFailed('Document storage metadata incomplete for scan.');
    }

    const result = await this.scanner.scan({
      documentId: doc.id,
      filename: doc.filename,
      declaredMimeType: doc.mimeType,
      declaredSizeBytes: doc.sizeBytes,
      s3Key: doc.s3Key,
    });

    const quarantine =
      !result.malwareClean ||
      result.verifiedMimeType.toLowerCase() !== doc.mimeType.toLowerCase() ||
      result.actualSizeBytes !== doc.sizeBytes;

    const updated = await this.prisma.supportingDocument.update({
      where: { id: doc.id },
      data: {
        scanStatus: quarantine
          ? DocumentScanStatus.QUARANTINED
          : DocumentScanStatus.CLEAN,
        contentHash: result.sha256,
        sizeBytes: result.actualSizeBytes,
        mimeType: result.verifiedMimeType,
        uploadedAt: new Date(),
        version: { increment: 1 },
        updatedBy: 'document-scanner',
      },
    });

    return serializeDocumentMetadata(updated);
  }

  /** Test helper — set mock scanner outcome before processUploadedDocument. */
  setMockScannerMode(
    mode: 'CLEAN' | 'MALWARE' | 'MIME_MISMATCH' | 'SIZE_MISMATCH',
  ): void {
    if (this.scanner instanceof MockDocumentScanner) {
      this.scanner.mode = mode;
    }
  }

  private requireTenant(tenantId?: string): string {
    if (!tenantId) throw missingTenant();
    return tenantId;
  }

  private async assertEncounter(tenantId: string, encounterId: string): Promise<void> {
    const row = await this.prisma.encounter.findFirst({
      where: { id: encounterId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!row) throw notFoundError(`Encounter ${encounterId} not found.`);
  }

  private async assertServiceLine(
    tenantId: string,
    encounterId: string,
    serviceLineId: string,
  ): Promise<void> {
    const row = await this.prisma.serviceLine.findFirst({
      where: { id: serviceLineId, tenantId, encounterId, deletedAt: null },
      select: { id: true },
    });
    if (!row) {
      throw notFoundError(
        `Service line ${serviceLineId} not found on encounter ${encounterId}.`,
      );
    }
  }

  private validateFilename(filename: string): void {
    const name = filename.trim();
    if (!name) throw validationFailed('filename is required.');
    if (name.includes('..') || name.includes('/') || name.includes('\\')) {
      throw validationFailed('filename must not contain path separators.', [
        { field: 'filename', issue: 'INVALID_FILENAME' },
      ]);
    }
    if (!/^[a-zA-Z0-9._ ()\-]+$/.test(name)) {
      throw validationFailed('filename contains invalid characters.', [
        { field: 'filename', issue: 'INVALID_FILENAME' },
      ]);
    }
  }

  private validateContentType(contentType: string): void {
    const ct = contentType.trim().toLowerCase();
    if (!ALLOWED_CONTENT_TYPES.has(ct)) {
      throw validationFailed(`contentType ${contentType} is not allowed.`, [
        { field: 'contentType', issue: 'UNSUPPORTED_MEDIA_TYPE' },
      ]);
    }
  }

  private validateSize(sizeBytes: number): void {
    const max = this.s3.getMaxDocumentBytes();
    if (sizeBytes < 1 || sizeBytes > max) {
      throw validationFailed(
        `sizeBytes must be between 1 and ${max}.`,
        [{ field: 'sizeBytes', issue: 'SIZE_LIMIT_EXCEEDED' }],
      );
    }
  }
}

export type { SupportingDocument };
