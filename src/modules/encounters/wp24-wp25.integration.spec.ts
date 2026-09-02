import {
  ActivityCodeSystem,
  DiagnosisType,
  DocumentKind,
  DocumentScanStatus,
  EncounterType,
} from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { S3ClientService } from '../../infrastructure/storage/s3.client';
import { ENCOUNTER_TYPE_CODE } from '../claim-submission/constants/xml.constants';
import { DocumentsService } from '../documents/documents.service';
import { MockDocumentScanner } from '../documents/ports/document-scanner';
import { isDocumentSubmissionReady } from '../documents/serializers/document.serializer';
import { EncountersService } from '../encounters/encounters.service';
import { EncounterIdempotencyStore } from '../encounters/services/idempotency.store';
import { StubFhirStructuralValidator } from '../encounters/ports/fhir-structural.validator';
import { StubTerminologyValidator } from '../encounters/ports/terminology.validator';

/**
 * WP-24 + WP-25 final integration verification (mocked persistence / S3 / scanner).
 * Confirms encounter CRUD+coding, document upload slot, scan lifecycle, metadata-only
 * reads, and Group H encounter-type map compatibility.
 */
describe('WP-24/WP-25 integration', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const patientId = '22222222-2222-2222-2222-222222222222';
  const visitId = '44444444-4444-4444-4444-444444444444';
  const encounterId = '33333333-3333-3333-3333-333333333333';
  const documentId = '55555555-5555-5555-5555-555555555555';

  let version = 1;
  let diagnoses: Array<Record<string, unknown>> = [];
  let serviceLines: Array<Record<string, unknown>> = [];
  let documents: Array<Record<string, unknown>> = [];
  let encounter: Record<string, unknown>;

  function detail() {
    return {
      ...encounter,
      version,
      diagnoses: [...diagnoses],
      serviceLines: serviceLines.map((l) => ({ ...l, observations: (l as { observations?: unknown[] }).observations ?? [] })),
      supportingDocuments: [...documents],
    };
  }

  function build() {
    version = 1;
    diagnoses = [];
    serviceLines = [];
    documents = [];
    encounter = {
      id: encounterId,
      tenantId,
      patientId,
      visitId,
      coverageId: null,
      caseId: null,
      facilityId: 'DHA-F-1',
      clinicianId: 'DHA-P-1234567',
      encounterType: EncounterType.Outpatient,
      startAt: new Date('2026-08-01T08:00:00.000Z'),
      endAt: null,
      attestedAt: null,
      createdAt: new Date('2026-08-01T08:00:00.000Z'),
      updatedAt: new Date('2026-08-01T08:00:00.000Z'),
      deletedAt: null,
      createdBy: 'tester',
      updatedBy: 'tester',
    };

    const tx = {
      encounter: {
        create: jest.fn().mockResolvedValue({ id: encounterId }),
        update: jest.fn().mockImplementation(async () => {
          version += 1;
          return {};
        }),
      },
      diagnosis: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          diagnoses = data.map((d: Record<string, unknown>, i: number) => ({
            id: `dx-${i}`,
            ...d,
          }));
          return { count: data.length };
        }),
        deleteMany: jest.fn().mockImplementation(async () => {
          diagnoses = [];
          return { count: 0 };
        }),
      },
      serviceLine: {
        create: jest.fn().mockImplementation(async ({ data }) => {
          const id = `line-${serviceLines.length + 1}`;
          const line = {
            id,
            ...data,
            quantity: data.quantity ?? 1,
            netAed: data.netAed,
            observations: [] as unknown[],
          };
          serviceLines.push(line);
          return { id };
        }),
        findMany: jest.fn().mockImplementation(async () =>
          serviceLines.map((l) => ({ id: (l as { id: string }).id })),
        ),
        deleteMany: jest.fn().mockImplementation(async () => {
          serviceLines = [];
          return { count: 0 };
        }),
      },
      activityObservation: {
        create: jest.fn().mockImplementation(async ({ data }) => {
          const line = serviceLines.find(
            (l) => (l as { id: string }).id === data.serviceLineId,
          ) as { observations: unknown[] } | undefined;
          if (line) {
            line.observations.push({
              id: `obs-${line.observations.length + 1}`,
              ...data,
              fileS3Key: null,
            });
          }
          return {};
        }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const prisma = {
      patient: { findFirst: jest.fn().mockResolvedValue({ id: patientId }) },
      coverage: { findFirst: jest.fn().mockResolvedValue(null) },
      visit: {
        findFirst: jest.fn().mockResolvedValue({
          id: visitId,
          tenantId,
          patientId,
          eligibilityState: 'Eligible',
          deletedAt: null,
        }),
      },
      encounter: {
        findFirst: jest.fn().mockImplementation(async () => detail()),
        findMany: jest.fn().mockImplementation(async () => [detail()]),
        count: jest.fn().mockResolvedValue(1),
        update: jest.fn().mockImplementation(async ({ data }) => {
          if (data.facilityId) encounter.facilityId = data.facilityId;
          if (data.clinicianId) encounter.clinicianId = data.clinicianId;
          if (data.encounterType) encounter.encounterType = data.encounterType;
          if (data.version?.increment) version += data.version.increment;
          else version += 1;
          return {};
        }),
        create: tx.encounter.create,
      },
      serviceLine: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      supportingDocument: {
        create: jest.fn().mockImplementation(async ({ data }) => {
          const row = {
            id: documentId,
            ...data,
            s3Bucket: null,
            s3Key: null,
            contentHash: null,
            uploadedAt: null,
            version: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            deletedAt: null,
          };
          documents.push(row);
          return row;
        }),
        update: jest.fn().mockImplementation(async ({ data }) => {
          const row = documents[0] as Record<string, unknown>;
          Object.assign(row, data);
          if (data.version?.increment) {
            row.version = Number(row.version ?? 1) + 1;
          }
          if (data.scanStatus) row.scanStatus = data.scanStatus;
          if (data.contentHash) row.contentHash = data.contentHash;
          if (data.uploadedAt) row.uploadedAt = data.uploadedAt;
          return row;
        }),
        findFirst: jest.fn().mockImplementation(async () => documents[0] ?? null),
        findMany: jest.fn().mockImplementation(async () => documents),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    const encounters = new EncountersService(
      prisma as never,
      new EncounterIdempotencyStore(redis as never),
      new StubFhirStructuralValidator(),
      new StubTerminologyValidator(),
    );

    const config = {
      get: (key: string) => {
        if (key === 's3.documentsBucket') return 'medexa-documents';
        if (key === 's3.uploadUrlExpiresSeconds') return 900;
        if (key === 's3.maxDocumentBytes') return 10 * 1024 * 1024;
        if (key === 'aws.region') return 'me-central-1';
        if (key === 'nodeEnv') return 'test';
        return undefined;
      },
    } as unknown as ConfigService;

    const scanner = new MockDocumentScanner();
    const documentsSvc = new DocumentsService(
      prisma as never,
      new S3ClientService(config),
      scanner,
    );

    return { encounters, documentsSvc, scanner, prisma };
  }

  function withS3SignedUrlMode<T>(fn: () => Promise<T>): Promise<T> {
    const prev = process.env.S3_LOCAL_UPLOAD;
    process.env.S3_LOCAL_UPLOAD = 'false';
    return fn().finally(() => {
      if (prev === undefined) delete process.env.S3_LOCAL_UPLOAD;
      else process.env.S3_LOCAL_UPLOAD = prev;
    });
  }

  it('creates, reads, and patches an encounter', async () => {
    const { encounters } = build();
    const created = await encounters.create(
      {
        patientId,
        visitId,
        class: 'OUTPATIENT',
        facilityId: 'DHA-F-1',
        clinician: 'DHA-P-1234567',
        period: { start: '2026-08-01T08:00:00.000Z' },
      },
      tenantId,
      'tester',
    );
    expect(created.id).toBe(encounterId);
    expect(created.status).toBe('OPEN');

    const patched = await encounters.patch(
      encounterId,
      { facilityId: 'DHA-F-2' },
      tenantId,
      'tester',
      '1',
    );
    expect(patched.facilityId).toBe('DHA-F-2');
    expect(patched.version).toBe(2);
  });

  it('replaces diagnoses and service-lines atomically', async () => {
    const { encounters } = build();
    await encounters.replaceDiagnoses(
      encounterId,
      { diagnoses: [{ type: 'PRINCIPAL', code: 'J02.9', description: 'Pharyngitis' }] },
      tenantId,
      'tester',
      '1',
    );
    const withDx = await encounters.getOne(encounterId, tenantId);
    expect(withDx.diagnoses).toHaveLength(1);
    expect(withDx.diagnoses[0].code).toBe('J02.9');

    await encounters.replaceServiceLines(
      encounterId,
      {
        serviceLines: [
          {
            code: '99213',
            codeSystem: 'CPT',
            net: 100,
            clinicianLicenceId: 'DHA-P-1234567',
            observations: [{ type: 'LOINC', code: '8480-6', value: '120' }],
          },
        ],
      },
      tenantId,
      'tester',
      String(withDx.version),
    );
    const withLines = await encounters.getOne(encounterId, tenantId);
    expect(withLines.serviceLines).toHaveLength(1);
    expect(withLines.serviceLines[0].observations).toHaveLength(1);
  });

  it('creates document upload slot and lists metadata only', async () => {
    const { documentsSvc } = build();
    await withS3SignedUrlMode(async () => {
      const slot = await documentsSvc.createUploadSlot(
        encounterId,
        {
          kind: DocumentKind.LAB_REPORT,
          filename: 'lab.pdf',
          contentType: 'application/pdf',
          sizeBytes: 2048,
        },
        tenantId,
        'tester',
      );
      expect(slot.documentId).toBe(documentId);
      expect(slot.uploadUrl).toMatch(/^https:\/\//);
      expect(slot.uploadUrl).toContain('X-Amz-Expires=900');
      expect(slot.maxBytes).toBe(10 * 1024 * 1024);

      const listed = await documentsSvc.listForEncounter(encounterId, tenantId);
      expect(listed.data[0].scanStatus).toBe(DocumentScanStatus.PENDING_SCAN);
      expect(listed.data[0].submissionReady).toBe(false);
      expect(JSON.stringify(listed)).not.toMatch(/s3Key|s3Bucket|downloadUrl|presigned/i);
    });
  });

  it('PENDING_SCAN → CLEAN marks submission-ready', async () => {
    const { documentsSvc, scanner } = build();
    await withS3SignedUrlMode(async () => {
      await documentsSvc.createUploadSlot(
        encounterId,
        {
          kind: 'CLINICAL_NOTES',
          filename: 'notes.pdf',
          contentType: 'application/pdf',
          sizeBytes: 100,
        },
        tenantId,
        'tester',
      );
      scanner.mode = 'CLEAN';
      const scanned = await documentsSvc.processUploadedDocument(documentId, tenantId);
      expect(scanned.scanStatus).toBe(DocumentScanStatus.CLEAN);
      expect(isDocumentSubmissionReady(scanned.scanStatus as DocumentScanStatus)).toBe(true);
    });
  });

  it('PENDING_SCAN → QUARANTINED is not submission-ready', async () => {
    const { documentsSvc, scanner } = build();
    await withS3SignedUrlMode(async () => {
      await documentsSvc.createUploadSlot(
        encounterId,
        {
          kind: 'IMAGING',
          filename: 'scan.png',
          contentType: 'image/png',
          sizeBytes: 100,
        },
        tenantId,
        'tester',
      );
      scanner.mode = 'MALWARE';
      const scanned = await documentsSvc.processUploadedDocument(documentId, tenantId);
      expect(scanned.scanStatus).toBe(DocumentScanStatus.QUARANTINED);
      expect(scanned.submissionReady).toBe(false);
    });
  });

  it('Group H encounter-type map covers all WP-24 classes', () => {
    expect(ENCOUNTER_TYPE_CODE[EncounterType.Outpatient]).toBe('1');
    expect(ENCOUNTER_TYPE_CODE[EncounterType.Inpatient]).toBe('2');
    expect(ENCOUNTER_TYPE_CODE[EncounterType.Emergency]).toBe('3');
    expect(ENCOUNTER_TYPE_CODE[EncounterType.DayCase]).toBe('4');
    expect(ActivityCodeSystem.CPT).toBeDefined();
    expect(DiagnosisType.Principal).toBeDefined();
  });
});
