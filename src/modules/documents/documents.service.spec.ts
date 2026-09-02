import { DocumentKind, DocumentScanStatus, EncounterType } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { S3ClientService } from '../../infrastructure/storage/s3.client';
import { DocumentsService } from './documents.service';
import { MockDocumentScanner } from './ports/document-scanner';

describe('DocumentsService (WP-25)', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const encounterId = '33333333-3333-3333-3333-333333333333';
  const documentId = '55555555-5555-5555-5555-555555555555';

  type UploadMode = 's3' | 'local';

  function setup(mode: UploadMode = 's3') {
    const envSnapshot = {
      S3_LOCAL_UPLOAD: process.env.S3_LOCAL_UPLOAD,
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
      AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
    };

    // Force S3 signed-URL path for production-like coverage without real AWS secrets.
    // Local mode exercises the intentional Nest /content PUT fallback.
    if (mode === 's3') {
      process.env.S3_LOCAL_UPLOAD = 'false';
    } else {
      process.env.S3_LOCAL_UPLOAD = 'true';
      delete process.env.AWS_ACCESS_KEY_ID;
      delete process.env.AWS_SECRET_ACCESS_KEY;
    }

    const docRow = {
      id: documentId,
      tenantId,
      encounterId,
      caseId: null,
      serviceLineId: null,
      kind: DocumentKind.LAB_REPORT,
      filename: 'lab.pdf',
      mimeType: 'application/pdf',
      scanStatus: DocumentScanStatus.PENDING_SCAN,
      s3Bucket: 'medexa-documents',
      s3Key: `tenants/${tenantId}/encounters/${encounterId}/documents/${documentId}/lab.pdf`,
      sizeBytes: 1024,
      contentHash: null,
      uploadedAt: null,
      version: 1,
      createdAt: new Date('2026-08-01T08:00:00.000Z'),
      updatedAt: new Date('2026-08-01T08:00:00.000Z'),
      deletedAt: null,
      createdBy: 'tester',
      updatedBy: 'tester',
    };

    const prisma = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: encounterId,
          encounterType: EncounterType.Outpatient,
        }),
      },
      serviceLine: { findFirst: jest.fn() },
      supportingDocument: {
        create: jest.fn().mockResolvedValue(docRow),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          ...docRow,
          ...data,
          scanStatus: data.scanStatus ?? docRow.scanStatus,
          contentHash: data.contentHash ?? docRow.contentHash,
          uploadedAt: data.uploadedAt ?? docRow.uploadedAt,
          version:
            typeof data.version === 'object' ? docRow.version + 1 : docRow.version,
        })),
        findFirst: jest.fn().mockResolvedValue(docRow),
        findMany: jest.fn().mockResolvedValue([docRow]),
      },
    };

    const config = {
      get: (key: string) => {
        if (key === 's3.documentsBucket') return 'medexa-documents';
        if (key === 's3.uploadUrlExpiresSeconds') return 900;
        if (key === 's3.maxDocumentBytes') return 25 * 1024 * 1024;
        if (key === 'aws.region') return 'me-central-1';
        if (key === 's3.kmsKeyId') return 'kms-stub';
        if (key === 'nodeEnv') return 'test';
        return undefined;
      },
    } as unknown as ConfigService;

    const s3 = new S3ClientService(config);
    const scanner = new MockDocumentScanner();
    const service = new DocumentsService(prisma as never, s3, scanner);

    const restoreEnv = () => {
      for (const [key, value] of Object.entries(envSnapshot)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };

    return { service, prisma, scanner, docRow, restoreEnv };
  }

  it('creates upload slot with presigned PUT URL', async () => {
    const { service, prisma, restoreEnv } = setup('s3');
    try {
      const result = await service.createUploadSlot(
        encounterId,
        {
          kind: 'LAB_REPORT',
          filename: 'lab.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
        },
        tenantId,
        'tester',
      );
      expect(result.documentId).toBe(documentId);
      expect(result.uploadUrl).toMatch(/^https:\/\//);
      expect(result.uploadUrl).toContain('X-Amz-Expires=900');
      expect(result.uploadUrl).not.toContain('AWS_SECRET');
      expect(result.uploadUrl).not.toContain('medexa-local-secret');
      expect(result.expiresAt).toBeTruthy();
      expect(result.maxBytes).toBe(25 * 1024 * 1024);
      expect(prisma.supportingDocument.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            caseId: null,
            scanStatus: DocumentScanStatus.PENDING_SCAN,
          }),
        }),
      );
    } finally {
      restoreEnv();
    }
  });

  it('returns local /content upload URL when S3 local mode is enabled', async () => {
    const { service, restoreEnv } = setup('local');
    try {
      const result = await service.createUploadSlot(
        encounterId,
        {
          kind: 'LAB_REPORT',
          filename: 'lab.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
        },
        tenantId,
        'tester',
      );
      expect(result.uploadUrl).toContain(
        `/encounters/${encounterId}/documents/${documentId}/content`,
      );
      expect(result.uploadUrl).not.toContain('X-Amz-');
    } finally {
      restoreEnv();
    }
  });

  it('rejects disallowed contentType', async () => {
    const { service, restoreEnv } = setup('s3');
    try {
      await expect(
        service.createUploadSlot(
          encounterId,
          {
            kind: 'LAB_REPORT',
            filename: 'x.exe',
            contentType: 'application/x-msdownload',
            sizeBytes: 10,
          },
          tenantId,
          't',
        ),
      ).rejects.toMatchObject({ response: { error: { code: 'VALIDATION_FAILED' } } });
    } finally {
      restoreEnv();
    }
  });

  it('lists metadata without storage internals', async () => {
    const { service, restoreEnv } = setup('s3');
    try {
      const result = await service.listForEncounter(encounterId, tenantId);
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).not.toHaveProperty('s3Key');
      expect(result.data[0]).not.toHaveProperty('s3Bucket');
      expect(result.data[0]).not.toHaveProperty('uploadUrl');
      expect(result.data[0].submissionReady).toBe(false);
    } finally {
      restoreEnv();
    }
  });

  it('transitions PENDING_SCAN → CLEAN', async () => {
    const { service, scanner, restoreEnv } = setup('s3');
    try {
      scanner.mode = 'CLEAN';
      const result = await service.processUploadedDocument(documentId, tenantId);
      expect(result.scanStatus).toBe(DocumentScanStatus.CLEAN);
      expect(result.submissionReady).toBe(true);
    } finally {
      restoreEnv();
    }
  });

  it('transitions PENDING_SCAN → QUARANTINED on malware', async () => {
    const { service, scanner, restoreEnv } = setup('s3');
    try {
      scanner.mode = 'MALWARE';
      const result = await service.processUploadedDocument(documentId, tenantId);
      expect(result.scanStatus).toBe(DocumentScanStatus.QUARANTINED);
      expect(result.submissionReady).toBe(false);
    } finally {
      restoreEnv();
    }
  });
});
