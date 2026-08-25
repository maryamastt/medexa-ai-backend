import { randomUUID } from 'crypto';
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

const enabled =
  process.env.RUN_WP26_WP27_POSTGRES === 'true' && Boolean(process.env.DATABASE_URL);
const describePostgres = enabled ? describe : describe.skip;

describePostgres('WP-26/WP-27 PostgreSQL verification', () => {
  jest.setTimeout(60_000);

  const db = new PrismaService();
  const tag = randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const patientId = randomUUID();
  const clinicianId = randomUUID();
  const actor = `wp26-wp27-qa-${tag}`;
  const icdCode = `QAI${tag}`;
  const cptCode = `QAC${tag}`;
  const ddcCode = `QAD${tag}`;
  const irdrgCode = `QAR${tag}`;
  const payerCode = `QAP${tag}`;
  const facilityCode = `QAF${tag}`;
  const denialCode = `QAN${tag}`;
  const phiMarker = `SENSITIVE-QA-${tag}`;

  let terminology: TerminologyMappingService;
  let encounters: EncountersService;
  let seeded = false;

  beforeAll(async () => {
    await db.$connect();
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
    await db.tenant.createMany({
      data: [
        { id: tenantId, name: `WP26 QA ${tag}`, slug: `wp26-qa-${tag.toLowerCase()}` },
        { id: otherTenantId, name: `WP26 Other QA ${tag}`, slug: `wp26-other-${tag.toLowerCase()}` },
      ],
    });
    await db.dictIcd10cm.create({ data: { code: icdCode, description: 'WP27 QA ICD' } });
    await db.dictCpt.create({ data: { code: cptCode, description: 'WP27 QA CPT' } });
    await db.dictDdc.create({ data: { code: ddcCode, description: 'WP27 QA DDC' } });
    await db.dictIrdrg.create({ data: { code: irdrgCode, description: 'WP27 QA IR-DRG' } });
    await db.denialCode.create({
      data: { code: denialCode, description: 'WP27 QA denial', family: 'QA' },
    });
    const payer = await db.payer.create({
      data: { payerCode, name: 'WP27 QA Payer' },
    });
    await db.facility.create({
      data: { tenantId, code: facilityCode, name: 'WP27 QA Facility' },
    });
    await db.appUser.create({
      data: {
        id: clinicianId,
        tenantId,
        cognitoSub: `wp27-qa-${tag}`,
        email: `wp27-${tag.toLowerCase()}@example.invalid`,
        displayName: 'WP27 QA Clinician',
      },
    });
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
    seeded = true;

    terminology = new TerminologyMappingService(db);
    encounters = new EncountersService(
      db,
      new EncounterIdempotencyStore({ get: jest.fn(), set: jest.fn() } as never),
      new FhirR4StructuralValidator(
        new FhirR4ValidationService(new QuarantineService(db)),
      ),
      new CanonicalTerminologyValidator(terminology),
    );

    expect(payer.id).toBeDefined();
  });

  afterAll(async () => {
    if (!seeded) {
      await db.onModuleDestroy();
      return;
    }
    await db.activityObservation.deleteMany({ where: { tenantId } });
    await db.serviceLine.deleteMany({ where: { tenantId } });
    await db.diagnosis.deleteMany({ where: { tenantId } });
    await db.encounter.deleteMany({ where: { tenantId } });
    await db.quarantinedResource.deleteMany({ where: { tenantId } });
    await db.patient.deleteMany({ where: { tenantId } });
    await db.appUser.deleteMany({ where: { tenantId } });
    await db.facility.deleteMany({ where: { tenantId } });
    await db.payer.deleteMany({ where: { payerCode } });
    await db.denialCode.deleteMany({ where: { code: denialCode } });
    await db.dictIrdrg.deleteMany({ where: { code: irdrgCode } });
    await db.dictDdc.deleteMany({ where: { code: ddcCode } });
    await db.dictCpt.deleteMany({ where: { code: cptCode } });
    await db.dictIcd10cm.deleteMany({ where: { code: icdCode } });
    await db.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
    await db.onModuleDestroy();
  });

  const baseDto = () => ({
    patientId,
    class: 'OUTPATIENT' as const,
    facilityId: facilityCode,
    clinician: clinicianId,
    period: { start: '2026-08-25T08:00:00.000Z' },
    diagnoses: [{ type: 'PRINCIPAL' as const, code: icdCode, description: phiMarker }],
    serviceLines: [
      { code: cptCode, codeSystem: 'CPT' as const, net: 100, clinicianLicenceId: clinicianId },
    ],
  });

  it('resolves all eight known reference types through the real mapping service', async () => {
    const cases: Array<[TerminologyType, string, string | undefined, string]> = [
      ['ICD10CM', icdCode, undefined, 'dict_icd10cm'],
      ['CPT', cptCode, undefined, 'dict_cpt'],
      ['DDC', ddcCode, undefined, 'dict_ddc'],
      ['IR_DRG', irdrgCode, undefined, 'dict_irdrg'],
      ['PAYER', payerCode, undefined, 'payer'],
      ['FACILITY', facilityCode, tenantId, 'facility'],
      ['CLINICIAN', clinicianId, tenantId, 'app_user'],
      ['DENIAL_CODE', denialCode, undefined, 'denial_code'],
    ];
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
      terminology.resolve('CLINICIAN', clinicianId, { tenantId: otherTenantId }),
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
      tenantId,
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
