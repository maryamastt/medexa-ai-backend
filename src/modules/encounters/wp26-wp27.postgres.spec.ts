import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { EncounterType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { FhirR4ValidationService } from '../../fhir/services/fhir-r4-validation.service';
import { QuarantineService } from '../../fhir/services/quarantine.service';
import {
  TerminologyMappingService,
  type TerminologyType,
} from '../../fhir/services/terminology-mapping.service';
import { CanonicalTerminologyValidator } from './adapters/canonical-terminology.validator';
import { FhirR4StructuralValidator } from './adapters/fhir-r4-structural.validator';
import { EncountersService } from './encounters.service';
import { EncounterIdempotencyStore } from './services/idempotency.store';

const requested = process.env.RUN_WP26_WP27_POSTGRES === 'true';
const databaseUrl = process.env.DATABASE_URL;
const environment = process.env.NODE_ENV?.toLowerCase();
let safeLocalDatabase = false;
if (requested && databaseUrl) {
  safeLocalDatabase = ['localhost', '127.0.0.1', '::1'].includes(
    new URL(databaseUrl).hostname,
  );
}
if (requested && (!databaseUrl || !environment || environment === 'production' || !safeLocalDatabase)) {
  throw new Error(
    'WP-26/WP-27 PostgreSQL tests require DATABASE_URL on localhost and an explicit non-production NODE_ENV.',
  );
}
const enabled = requested && Boolean(databaseUrl) && safeLocalDatabase;
const describePostgres = enabled ? describe : describe.skip;

describePostgres('WP-26/WP-27 PostgreSQL verification', () => {
  jest.setTimeout(60_000);

  const db = new PrismaService({
    get: (key: string) =>
      key === 'database'
        ? { authMode: 'password', url: process.env.DATABASE_URL }
        : undefined,
  } as ConfigService);
  const tag = randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  let tenantId: string;
  const otherTenantId = randomUUID();
  const patientId = randomUUID();
  let visitId: string;
  let clinicianCode: string;
  const actor = `wp26-wp27-qa-${tag}`;
  const icdCode = 'I10';
  const cptCode = '99213';
  let ddcCode: string | undefined;
  let irdrgCode: string | undefined;
  const payerCode = 'MOCK-QA';
  const facilityCode = 'QA-FACILITY';
  const denialCode = 'CO-151';
  const phiMarker = `SENSITIVE-QA-${tag}`;

  let terminology: TerminologyMappingService;
  let encounters: EncountersService;
  let connected = false;
  let writesStarted = false;

  beforeAll(async () => {
    await db.$connect();
    connected = true;
    const readiness = await db.$queryRaw<Array<{ quarantine_exists: boolean; denial_family_exists: boolean }>>`
      SELECT
        to_regclass('public.canonical_quarantine') IS NOT NULL AS quarantine_exists,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'denial_code'
            AND column_name = 'root_cause_family'
        ) AS denial_family_exists
    `;
    if (!readiness[0]?.quarantine_exists || !readiness[0]?.denial_family_exists) {
      throw new Error(
        'WP26_WP27_DB_SCHEMA_NOT_READY: canonical_quarantine and current denial_code columns are required.',
      );
    }
    const clinician = await db.appUser.findFirstOrThrow({
      where: {
        cognitoSub: {
          in: ['eligibility-qa-reviewer', 'qa-synthetic-eligibility-reviewer-v1'],
        },
        status: 'ACTIVE',
        deletedAt: null,
        tenant: { slug: { contains: 'qa', mode: 'insensitive' } },
      },
      include: { tenant: true },
    });
    tenantId = clinician.tenantId;
    clinicianCode = clinician.cognitoSub;
    writesStarted = true;
    await db.tenant.create({
      data: {
        id: otherTenantId,
        name: `WP26 Other QA ${tag}`,
        slug: `wp26-other-${tag.toLowerCase()}`,
      },
    });
    await Promise.all([
      db.dictIcd10cm.findFirstOrThrow({ where: { code: icdCode, active: true } }),
      db.dictCpt.findFirstOrThrow({ where: { code: cptCode, active: true } }),
      db.payer.findFirstOrThrow({ where: { payerCode, active: true, deletedAt: null } }),
      db.facility.findFirstOrThrow({ where: { tenantId, code: facilityCode, active: true } }),
      db.denialCode.findUniqueOrThrow({ where: { code: denialCode } }),
    ]);
    ddcCode = (await db.dictDdc.findFirst({ where: { active: true }, orderBy: { code: 'asc' } }))?.code;
    irdrgCode = (await db.dictIrdrg.findFirst({ where: { active: true }, orderBy: { code: 'asc' } }))?.code;
    await db.patient.create({
      data: {
        id: patientId,
        tenantId,
        mrn: `MRN-${tag}`,
        emiratesIdEnc: Buffer.from(`eid-${tag}`),
        emiratesIdHash: `eid-hash-${tag}`,
        fullNameEnc: Buffer.from(`name-${tag}`),
        source: 'QA',
        createdBy: actor,
        updatedBy: actor,
      },
    });
    visitId = randomUUID();
    await db.visit.create({
      data: {
        id: visitId,
        tenantId,
        patientId,
        facilityId: facilityCode,
        department: 'General Medicine',
        departmentKey: 'general medicine',
        visitType: 'WALK_IN',
        eligibilityState: 'Eligible',
        registeredOn: new Date('2026-08-25'),
        checkedInAt: new Date('2026-08-25T08:00:00.000Z'),
        checkedInById: clinician.id,
        createdBy: actor,
        updatedBy: actor,
      },
    });
    terminology = new TerminologyMappingService(db);
    encounters = new EncountersService(
      db,
      new EncounterIdempotencyStore({ get: jest.fn(), set: jest.fn() } as never),
      new FhirR4StructuralValidator(
        new FhirR4ValidationService(new QuarantineService(db)),
      ),
      new CanonicalTerminologyValidator(terminology),
    );

  });

  afterAll(async () => {
    if (!connected) {
      await db.onModuleDestroy();
      return;
    }
    try {
      if (writesStarted) {
        const encounterIds = (await db.encounter.findMany({
          where: { patientId, createdBy: actor },
          select: { id: true },
        })).map(({ id }) => id);
        const lineIds = (await db.serviceLine.findMany({
          where: { encounterId: { in: encounterIds }, createdBy: actor },
          select: { id: true },
        })).map(({ id }) => id);
        await db.activityObservation.deleteMany({ where: { serviceLineId: { in: lineIds } } });
        await db.supportingDocument.deleteMany({ where: { encounterId: { in: encounterIds } } });
        await db.serviceLine.deleteMany({ where: { encounterId: { in: encounterIds }, createdBy: actor } });
        await db.diagnosis.deleteMany({ where: { encounterId: { in: encounterIds }, createdBy: actor } });
        await db.encounter.deleteMany({ where: { id: { in: encounterIds }, createdBy: actor } });
        await db.quarantinedResource.deleteMany({ where: { createdBy: actor } });
        await db.patient.deleteMany({ where: { id: patientId, createdBy: actor } });
        await db.visit.deleteMany({ where: { id: visitId, createdBy: actor } });
        await db.tenant.deleteMany({ where: { id: otherTenantId } });
      }
    } finally {
      await db.onModuleDestroy();
    }
  });

  const baseDto = () => ({
    patientId,
    visitId,
    class: 'OUTPATIENT' as const,
    facilityId: facilityCode,
    clinician: clinicianCode,
    period: { start: '2026-08-25T08:00:00.000Z' },
    diagnoses: [{ type: 'PRINCIPAL' as const, code: icdCode, description: phiMarker }],
    serviceLines: [
      { code: cptCode, codeSystem: 'CPT' as const, net: 100, clinicianLicenceId: clinicianCode },
    ],
  });

  it('resolves every repository-backed known reference through the real mapping service', async () => {
    const cases: Array<[TerminologyType, string, string | undefined, string]> = [
      ['ICD10CM', icdCode, undefined, 'dict_icd10cm'],
      ['CPT', cptCode, undefined, 'dict_cpt'],
      ['PAYER', payerCode, undefined, 'payer'],
      ['FACILITY', facilityCode, tenantId, 'facility'],
      ['CLINICIAN', clinicianCode, tenantId, 'app_user'],
      ['DENIAL_CODE', denialCode, undefined, 'denial_code'],
    ];
    if (ddcCode) cases.push(['DDC', ddcCode, undefined, 'dict_ddc']);
    if (irdrgCode) cases.push(['IR_DRG', irdrgCode, undefined, 'dict_irdrg']);
    for (const [type, code, scopedTenant, source] of cases) {
      await expect(
        terminology.resolve(type, code, { tenantId: scopedTenant }),
      ).resolves.toMatchObject({ mapped: true, canonicalCode: code, source });
    }
  });

  it('returns UNMAPPED for an unknown value in every reference type', async () => {
    const types: TerminologyType[] = [
      'ICD10CM', 'CPT', 'DDC', 'IR_DRG', 'PAYER', 'FACILITY', 'CLINICIAN', 'DENIAL_CODE',
    ];
    for (const type of types) {
      await expect(
        terminology.resolve(type, `UNKNOWN-${tag}`, { tenantId }),
      ).resolves.toMatchObject({ mapped: false, reason: 'UNMAPPED' });
    }
  });

  it('does not resolve tenant-owned references across tenants', async () => {
    await expect(
      terminology.resolve('FACILITY', facilityCode, { tenantId: otherTenantId }),
    ).resolves.toMatchObject({ mapped: false, reason: 'UNMAPPED' });
    await expect(
      terminology.resolve('CLINICIAN', clinicianCode, { tenantId: otherTenantId }),
    ).resolves.toMatchObject({ mapped: false, reason: 'UNMAPPED' });
  });

  it('CASE A: quarantines structural failure before terminology and persistence', async () => {
    const resolveSpy = jest.spyOn(terminology, 'resolve');
    const beforeEncounterCount = await db.encounter.count({ where: { tenantId } });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    let caught: any;
    try {
      await encounters.create({ ...baseDto(), period: [] as never }, tenantId, actor);
    } catch (error) {
      caught = error;
    }
    const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .flat().join(' ');
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();

    expect(caught?.getResponse()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', category: 'FHIR_STRUCTURE_INVALID' },
    });
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(await db.encounter.count({ where: { tenantId } })).toBe(beforeEncounterCount);
    const quarantine = await db.quarantinedResource.findFirstOrThrow({
      where: { tenantId, resourceType: 'Encounter', createdBy: actor },
      orderBy: { createdAt: 'desc' },
    });
    const issues = quarantine.issues as Array<{ path: string }>;
    const payload = quarantine.payload as Record<string, unknown>;
    expect(issues.some((entry) => entry.path === 'period')).toBe(true);
    expect(payload).toMatchObject({
      source: 'ENCOUNTER_API',
      correlationId: caught.getResponse().error.correlationId,
      algorithm: 'AES-256-GCM',
      encrypted: expect.any(String),
    });
    expect(JSON.stringify(payload)).not.toContain(phiMarker);
    expect(logged).not.toContain(phiMarker);
    resolveSpy.mockRestore();
  });

  it('CASE B: rejects structurally valid unmapped terminology without persistence', async () => {
    const beforeEncounterCount = await db.encounter.count({ where: { tenantId } });
    const beforeQuarantineCount = await db.quarantinedResource.count({ where: { tenantId } });
    const dto = baseDto();
    dto.diagnoses[0].code = `UNKNOWN-${tag}`;
    await expect(encounters.create(dto, tenantId, actor)).rejects.toMatchObject({
      response: { error: { code: 'TERMINOLOGY_UNMAPPED' } },
    });
    expect(await db.encounter.count({ where: { tenantId } })).toBe(beforeEncounterCount);
    expect(await db.quarantinedResource.count({ where: { tenantId } })).toBe(beforeQuarantineCount);
  });

  it('CASE C: persists after both structural and terminology gates pass', async () => {
    const beforeQuarantineCount = await db.quarantinedResource.count({ where: { tenantId } });
    const result = await encounters.create(baseDto(), tenantId, actor);
    expect(result).toMatchObject({
      id: expect.any(String),
      class: 'OUTPATIENT',
    });
    const persisted = await db.encounter.findFirstOrThrow({
      where: { id: result.id, tenantId },
      include: { diagnoses: true, serviceLines: true },
    });
    expect(persisted.encounterType).toBe(EncounterType.Outpatient);
    expect(persisted.diagnoses).toHaveLength(1);
    expect(persisted.serviceLines).toHaveLength(1);
    expect(await db.quarantinedResource.count({ where: { tenantId } })).toBe(beforeQuarantineCount);
  });
});
