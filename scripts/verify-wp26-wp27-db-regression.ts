import 'dotenv/config';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaService as TenantPrismaService } from '../src/infrastructure/prisma/prisma.service';
import type { PrismaService as EncounterPrismaService } from '../src/infrastructure/database/prisma.service';
import { PatientsService } from '../src/modules/patients/patients.service';
import { generateCoherentEmiratesId } from '../src/modules/patients/utils/emirates-id.util';
import { EncountersService } from '../src/modules/encounters/encounters.service';
import { EncounterIdempotencyStore } from '../src/modules/encounters/services/idempotency.store';
import { FhirR4ValidationService } from '../src/fhir/services/fhir-r4-validation.service';
import { QuarantineService } from '../src/fhir/services/quarantine.service';
import { TerminologyMappingService } from '../src/fhir/services/terminology-mapping.service';
import { FhirR4StructuralValidator } from '../src/modules/encounters/adapters/fhir-r4-structural.validator';
import { CanonicalTerminologyValidator } from '../src/modules/encounters/adapters/canonical-terminology.validator';

function assertLocal(): void {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const environment = process.env.NODE_ENV?.toLowerCase();
  if (!environment || environment === 'production') {
    throw new Error('WP-26/WP-27 DB regression requires an explicit non-production NODE_ENV.');
  }
  if (process.env.RUN_WP26_WP27_DB_REGRESSION !== 'true') {
    throw new Error('RUN_WP26_WP27_DB_REGRESSION=true is required.');
  }
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error('Refusing to run the QA regression against a non-local host.');
  }
}

async function main(): Promise<void> {
  assertLocal();
  const tag = randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  const actor = `wp26-wp27-regression-${tag}`;
  const mrn = `WP-REG-${tag}`;
  const encounterDb = new PrismaClient();
  const encounterServicesDb = encounterDb as unknown as EncounterPrismaService;
  const tenantDb = new TenantPrismaService(new ConfigService({
    database: { url: process.env.DATABASE_URL },
  }));
  let patientId: string | undefined;
  let visitId: string | undefined;
  let encounterId: string | undefined;

  await encounterDb.$connect();
  await tenantDb.onModuleInit();
  try {
    const clinician = await encounterDb.appUser.findFirstOrThrow({
      where: {
        cognitoSub: {
          in: ['eligibility-qa-reviewer', 'qa-synthetic-eligibility-reviewer-v1'],
        },
        status: 'ACTIVE',
        deletedAt: null,
        tenant: { slug: { contains: 'qa', mode: 'insensitive' } },
      },
      include: { tenant: true },
      orderBy: { cognitoSub: 'asc' },
    });
    const tenantId = clinician.tenantId;
    const patients = new PatientsService(tenantDb);
    const tenantContext = { tenantId, userId: clinician.id, role: 'QA' };
    const createdPatient = await tenantDb.runWithTenant(tenantContext, () =>
      patients.ingestPatient({
        emiratesId: generateCoherentEmiratesId(mrn),
        fullName: 'WP Regression Patient',
        mrn,
        source: 'HIS_INGEST',
      }, tenantId, actor),
    );
    patientId = createdPatient.id;
    visitId = randomUUID();
    await encounterDb.visit.create({
      data: {
        id: visitId,
        tenantId,
        patientId,
        facilityId: 'QA-FACILITY',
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
    const foundPatient = await tenantDb.runWithTenant(tenantContext, () =>
      patients.lookupPatient({ mrn }, tenantId),
    );

    const terminology = new TerminologyMappingService(encounterServicesDb);
    const encounters = new EncountersService(
      encounterServicesDb,
      new EncounterIdempotencyStore({ get: async () => null, set: async () => undefined } as never),
      new FhirR4StructuralValidator(
        new FhirR4ValidationService(new QuarantineService(encounterServicesDb)),
      ),
      new CanonicalTerminologyValidator(terminology),
    );
    const createdEncounter = await encounters.create({
      patientId,
      visitId,
      class: 'OUTPATIENT',
      facilityId: 'QA-FACILITY',
      clinician: clinician.cognitoSub,
      period: { start: '2026-08-25T08:00:00.000Z' },
      diagnoses: [{ type: 'PRINCIPAL', code: 'I10', description: 'QA diagnosis' }],
      serviceLines: [{
        code: '99213',
        codeSystem: 'CPT',
        net: 100,
        clinicianLicenceId: clinician.cognitoSub,
      }],
    }, tenantId, actor);
    encounterId = createdEncounter.id;

    const diagnosisResult = await encounters.replaceDiagnoses(
      encounterId,
      { diagnoses: [{ type: 'SECONDARY', code: 'I10', description: 'QA replacement diagnosis' }] },
      tenantId,
      actor,
      String(createdEncounter.version),
    );
    const serviceLineResult = await encounters.replaceServiceLines(
      encounterId,
      { serviceLines: [{
        code: '99213',
        codeSystem: 'CPT',
        net: 125,
        clinicianLicenceId: clinician.cognitoSub,
      }] },
      tenantId,
      actor,
      String(diagnosisResult.version),
    );
    const persisted = await encounterDb.encounter.findFirstOrThrow({
      where: { id: encounterId, tenantId, patientId },
      include: { diagnoses: true, serviceLines: true },
    });

    process.stdout.write(`${JSON.stringify({
      safety: { hostCategory: 'LOCAL', production: false },
      patient: {
        ingestion: createdPatient.id === foundPatient.id ? 'PASS' : 'FAIL',
        lookup: foundPatient.mrn === mrn ? 'PASS' : 'FAIL',
      },
      encounter: {
        creation: persisted.id === encounterId ? 'PASS' : 'FAIL',
        diagnosisReplacement: persisted.diagnoses.length === 1 && persisted.diagnoses[0].type === 'Secondary' ? 'PASS' : 'FAIL',
        serviceLineReplacement: persisted.serviceLines.length === 1 && Number(persisted.serviceLines[0].netAed) === 125 ? 'PASS' : 'FAIL',
        finalVersion: serviceLineResult.version,
      },
    }, null, 2)}\n`);
  } finally {
    if (encounterId) {
      const lineIds = (await encounterDb.serviceLine.findMany({
        where: { encounterId, createdBy: actor }, select: { id: true },
      })).map(({ id }) => id);
      await encounterDb.activityObservation.deleteMany({ where: { serviceLineId: { in: lineIds } } });
      await encounterDb.supportingDocument.deleteMany({ where: { encounterId } });
      await encounterDb.serviceLine.deleteMany({ where: { encounterId, createdBy: actor } });
      await encounterDb.diagnosis.deleteMany({ where: { encounterId, createdBy: actor } });
      await encounterDb.encounter.deleteMany({ where: { id: encounterId, createdBy: actor } });
    }
    if (patientId) {
      await encounterDb.patient.deleteMany({ where: { id: patientId, createdBy: actor } });
    }
    if (visitId) {
      await encounterDb.visit.deleteMany({ where: { id: visitId, createdBy: actor } });
    }
    await tenantDb.onModuleDestroy();
    await encounterDb.$disconnect();
  }
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
