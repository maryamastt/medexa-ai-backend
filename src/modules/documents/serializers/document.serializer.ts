import {
  DocumentKind,
  DocumentScanStatus,
  type SupportingDocument,
} from '@prisma/client';

/** Only CLEAN documents are submission-ready (WP-25). */
export function isDocumentSubmissionReady(
  scanStatus: DocumentScanStatus,
): boolean {
  return scanStatus === DocumentScanStatus.CLEAN;
}

export function serializeDocumentMetadata(doc: SupportingDocument) {
  return {
    id: doc.id,
    encounterId: doc.encounterId,
    kind: doc.kind,
    filename: doc.filename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    scanStatus: doc.scanStatus,
    submissionReady: isDocumentSubmissionReady(doc.scanStatus),
    uploadedAt: doc.uploadedAt?.toISOString() ?? null,
    version: doc.version,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    // Intentionally omitted: s3Bucket, s3Key, contentHash internals, download URLs
  };
}

export const DOCUMENT_KINDS = Object.values(DocumentKind) as string[];

export const ALLOWED_CONTENT_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'text/plain',
  'application/xml',
  'text/xml',
]);
