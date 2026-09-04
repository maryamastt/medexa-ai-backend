import { PatientsService } from './patients.service';
import { PatientsController } from './patients.controller';
import { encryptField } from './utils/emirates-id.util';

type ClaimFixture = {
  id: string;
  tenantId: string;
  claimId: string;
  status: string;
  grossAed: number;
  patientShareAed: number;
  netAed: number;
  createdAt: Date;
  deletedAt: Date | null;
  payer: { name: string };
};

type CaseFixture = {
  id: string;
  tenantId: string;
  caseRef: string;
  status: string;
  serviceSummary: string;
  workflowStep: string;
  riskLevel: string;
  readinessScore: number;
  deletedAt: Date | null;
  claimSubmissions: ClaimFixture[];
};

type PatientFixture = {
  id: string;
  tenantId: string;
  mrn: string;
  fullNameEnc: Buffer;
  createdAt: Date;
  deletedAt: Date | null;
  cases: CaseFixture[];
};

describe('All Claims patient projection', () => {
  it('persists through canonical Patient ingest, then GET returns one NO_CLAIM row', async () => {
    const harness = persistenceHarness();
    const service = harness.service;
    const controller = new PatientsController(service, {} as never, {} as never);
    const patient = await service.ingestPatient({
      emiratesId: '784-1990-1234567-1',
      fullName: 'Amina Al Mansoori',
      mrn: 'MRN-1001',
    }, 'tenant-a');

    expect(harness.patientCreate).toHaveBeenCalledTimes(1);
    const response = await controller.listAllClaims('tenant-a');
    const rows = response.data;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      patientId: patient.id,
      patientMrn: 'MRN-1001',
      patientName: 'Amina Al Mansoori',
      claimId: null,
      claimNumber: null,
      claimStatus: 'NO_CLAIM',
      grossAed: 0,
      netAed: 0,
    });
  });

  it('replaces the persisted patient placeholder with a real ClaimSubmission', async () => {
    const harness = persistenceHarness();
    const patient = await harness.service.ingestPatient({
      emiratesId: '784-1990-1234567-1',
      fullName: 'Amina Al Mansoori',
      mrn: 'MRN-1001',
    }, 'tenant-a');
    expect(await harness.service.listAllClaims('tenant-a')).toEqual([
      expect.objectContaining({ patientId: patient.id, claimId: null }),
    ]);

    harness.addClaim(patient.id, claimFixture('tenant-a', 'CLM-REAL'));
    const rows = await harness.service.listAllClaims('tenant-a');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ patientId: patient.id, claimId: 'CLM-REAL' });
    expect(rows).not.toContainEqual(expect.objectContaining({ claimId: null }));
  });

  it('returns the real claim and no placeholder when a patient has one claim', async () => {
    const service = persistedService([
      patientFixture('tenant-a', 'patient-a', [claimFixture('tenant-a', 'CLM-1001')]),
    ]);

    const rows = await service.listAllClaims('tenant-a');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      patientId: 'patient-a',
      claimId: 'CLM-1001',
      claimNumber: 'CLM-1001',
      claimStatus: 'Submitted',
      grossAed: 1250,
      netAed: 1100,
    });
    expect(rows).not.toContainEqual(expect.objectContaining({ claimId: null }));
  });

  it('preserves every real claim row for a patient with multiple claims', async () => {
    const service = persistedService([
      patientFixture('tenant-a', 'patient-a', [
        claimFixture('tenant-a', 'CLM-1001'),
        claimFixture('tenant-a', 'CLM-1002'),
      ]),
    ]);

    const rows = await service.listAllClaims('tenant-a');

    expect(rows.map((row) => row.claimId).sort()).toEqual(['CLM-1001', 'CLM-1002']);
    expect(rows).not.toContainEqual(expect.objectContaining({ claimId: null }));
  });

  it('filters patients, cases, and claims to the requested tenant', async () => {
    const service = persistedService([
      patientFixture('tenant-a', 'patient-a', [claimFixture('tenant-a', 'CLM-A')]),
      patientFixture('tenant-b', 'patient-b', [claimFixture('tenant-b', 'CLM-B')]),
    ]);

    const rows = await service.listAllClaims('tenant-a');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ patientId: 'patient-a', claimId: 'CLM-A' });
    expect(rows).not.toContainEqual(expect.objectContaining({ patientId: 'patient-b' }));
  });

  it('excludes soft-deleted patients, cases, and claim submissions', async () => {
    const deletedPatient = patientFixture('tenant-a', 'deleted-patient', []);
    deletedPatient.deletedAt = new Date('2026-08-25T10:00:00.000Z');
    const deletedCase = patientFixture(
      'tenant-a',
      'patient-deleted-case',
      [claimFixture('tenant-a', 'CLM-DELETED-CASE')],
    );
    deletedCase.cases[0].deletedAt = new Date('2026-08-25T10:00:00.000Z');
    const deletedClaim = patientFixture(
      'tenant-a',
      'patient-deleted-claim',
      [claimFixture('tenant-a', 'CLM-DELETED-CLAIM')],
    );
    deletedClaim.cases[0].claimSubmissions[0].deletedAt = new Date('2026-08-25T10:00:00.000Z');
    const service = persistedService([deletedPatient, deletedCase, deletedClaim]);

    const rows = await service.listAllClaims('tenant-a');

    expect(rows.map((row) => row.patientId).sort()).toEqual([
      'patient-deleted-case',
      'patient-deleted-claim',
    ]);
    expect(rows.every((row) => row.claimId === null)).toBe(true);
  });
});

function persistenceHarness() {
  const patients: PatientFixture[] = [];
  const patientCreate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const now = new Date('2026-08-25T08:00:00.000Z');
    const row: PatientFixture = {
      id: String(data.id),
      tenantId: String(data.tenantId),
      mrn: String(data.mrn),
      fullNameEnc: Buffer.from(data.fullNameEnc as Uint8Array),
      createdAt: now,
      deletedAt: null,
      cases: [],
    };
    patients.push(row);
    return row;
  });
  const prisma = {
    canPersist: () => true,
    db: {
      tenant: { upsert: jest.fn() },
      patient: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: patientCreate,
        findMany: filteredPatientFindMany(patients),
      },
    },
  };
  return {
    service: new PatientsService(prisma as never),
    patientCreate,
    addClaim(patientId: string, claim: ClaimFixture) {
      const patient = patients.find((row) => row.id === patientId);
      if (!patient) throw new Error(`Missing patient fixture ${patientId}`);
      patient.cases = patientFixture(patient.tenantId, patient.id, [claim]).cases;
    },
  };
}

function persistedService(patients: PatientFixture[]): PatientsService {
  const findMany = filteredPatientFindMany(patients);
  const prisma = {
    canPersist: () => true,
    db: { patient: { findMany } },
  };
  return new PatientsService(prisma as never);
}

function filteredPatientFindMany(patients: PatientFixture[]) {
  return jest.fn(async (args: {
    where: { tenantId: string; deletedAt: null };
    select: {
      cases: { where: { tenantId: string; deletedAt: null }; select: {
        claimSubmissions: { where: { tenantId: string; deletedAt: null } };
      } };
    };
  }) => patients
    .filter((patient) => patient.tenantId === args.where.tenantId && !patient.deletedAt)
    .map((patient) => ({
      ...patient,
      cases: patient.cases
        .filter((caseRow) =>
          caseRow.tenantId === args.select.cases.where.tenantId && !caseRow.deletedAt)
        .map((caseRow) => ({
          ...caseRow,
          claimSubmissions: caseRow.claimSubmissions.filter((claim) =>
            claim.tenantId === args.select.cases.select.claimSubmissions.where.tenantId
            && !claim.deletedAt),
        })),
    })));
}

function patientFixture(
  tenantId: string,
  id: string,
  claims: ClaimFixture[],
): PatientFixture {
  return {
    id,
    tenantId,
    mrn: `MRN-${id}`,
    fullNameEnc: encryptField(`Patient ${id}`),
    createdAt: new Date('2026-08-25T08:00:00.000Z'),
    deletedAt: null,
    cases: claims.length === 0 ? [] : [{
      id: `case-${id}`,
      tenantId,
      caseRef: `CASE-${id}`,
      status: 'Approved',
      serviceSummary: 'Outpatient service',
      workflowStep: 'Pre-Authorization',
      riskLevel: 'Low',
      readinessScore: 96,
      deletedAt: null,
      claimSubmissions: claims,
    }],
  };
}

function claimFixture(tenantId: string, claimId: string): ClaimFixture {
  return {
    id: `row-${claimId}`,
    tenantId,
    claimId,
    status: 'Submitted',
    grossAed: 1250,
    patientShareAed: 150,
    netAed: 1100,
    createdAt: new Date('2026-08-25T09:00:00.000Z'),
    deletedAt: null,
    payer: { name: 'Daman' },
  };
}
