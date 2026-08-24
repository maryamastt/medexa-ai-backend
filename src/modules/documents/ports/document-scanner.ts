import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';

export type DocumentScanInput = {
  documentId: string;
  filename: string;
  declaredMimeType: string;
  declaredSizeBytes: number;
  /** Internal key — scanner may HeadObject in production; mock ignores. */
  s3Key: string;
};

export type DocumentScanResult = {
  malwareClean: boolean;
  verifiedMimeType: string;
  actualSizeBytes: number;
  sha256: string;
  quarantineReason?: string;
};

/**
 * WP-25 replaceable scanner port — malware, MIME verify, size verify, SHA-256.
 */
export abstract class DocumentScanner {
  abstract scan(input: DocumentScanInput): Promise<DocumentScanResult>;
}

export type MockScannerMode = 'CLEAN' | 'MALWARE' | 'MIME_MISMATCH' | 'SIZE_MISMATCH';

/**
 * TEMPORARY local/test scanner. Production replaces with AV + content-sniff + HeadObject.
 * Mode is controllable for integration tests (PENDING_SCAN → CLEAN | QUARANTINED).
 */
@Injectable()
export class MockDocumentScanner extends DocumentScanner {
  mode: MockScannerMode = 'CLEAN';

  async scan(input: DocumentScanInput): Promise<DocumentScanResult> {
    const sha256 = createHash('sha256')
      .update(`${input.s3Key}:${input.declaredSizeBytes}:${input.filename}`)
      .digest('hex');

    if (this.mode === 'MALWARE') {
      return {
        malwareClean: false,
        verifiedMimeType: input.declaredMimeType,
        actualSizeBytes: input.declaredSizeBytes,
        sha256,
        quarantineReason: 'MALWARE_DETECTED',
      };
    }
    if (this.mode === 'MIME_MISMATCH') {
      return {
        malwareClean: true,
        verifiedMimeType: 'application/octet-stream',
        actualSizeBytes: input.declaredSizeBytes,
        sha256,
        quarantineReason: 'MIME_MISMATCH',
      };
    }
    if (this.mode === 'SIZE_MISMATCH') {
      return {
        malwareClean: true,
        verifiedMimeType: input.declaredMimeType,
        actualSizeBytes: input.declaredSizeBytes + 1,
        sha256,
        quarantineReason: 'SIZE_MISMATCH',
      };
    }
    return {
      malwareClean: true,
      verifiedMimeType: input.declaredMimeType,
      actualSizeBytes: input.declaredSizeBytes,
      sha256,
    };
  }
}
