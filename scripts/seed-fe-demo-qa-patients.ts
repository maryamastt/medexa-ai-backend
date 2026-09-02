/**
 * Copy Eligibility QA synthetic patients into the FE demo tenant so check-in
 * works without switching NEXT_PUBLIC_TENANT_ID.
 *
 * Run: npm run seed:fe-demo-qa-patients
 */
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { hashPhi } from '../src/infrastructure/database/phi-crypto';
import { Coverage } from '../src/modules/encounters/entities/coverage.entity';
import { Facility } from '../src/modules/encounters/entities/facility.entity';
import { Patient } from '../src/modules/encounters/entities/patient.entity';
import { Payer } from '../src/modules/encounters/entities/payer.entity';
import { NetworkStatus } from '../src/modules/eligibility/eligibility.types';
import {
  ELIGIBILITY_QA_SCENARIOS,
  type EligibilityQaScenario,
} from '../src/modules/eligibility/qa/eligibility-qa-scenarios';

const FE_DEMO_TENANT_ID =
  process.env.FE_DEMO_TENANT_ID ?? 'ac946e7c-2d90-4443-941a-4c7f45258bc4';
const FE_DEMO_FACILITY_CODE = process.env.FE_DEMO_FACILITY_CODE ?? 'DHA-F-0001009';

function coveragePeriod(
  window: 'ACTIVE' | 'EXPIRED',
  today: Date,
): { effectiveFrom: string; effectiveTo: string } {
  const start = new Date(today);
  const end = new Date(today);
  if (window === 'EXPIRED') {
    start.setUTCDate(start.getUTCDate() - 365);
    end.setUTCDate(end.getUTCDate() - 1);
  } else {
    start.setUTCDate(start.getUTCDate() - 30);
    end.setUTCDate(end.getUTCDate() + 30);
  }
  return {
    effectiveFrom: start.toISOString().slice(0, 10),
    effectiveTo: end.toISOString().slice(0, 10),
  };
}

async function upsertScenarioPatient(
  manager: DataSource['manager'],
  tenantId: string,
  payer: Payer,
  scenario: EligibilityQaScenario,
): Promise<{ emiratesId: string; mrn: string; key: string }> {
  const patientRepo = manager.getRepository(Patient);
  let patient = await patientRepo.findOne({ where: { tenantId, mrn: scenario.mrn } });
  if (!patient) {
    patient = patientRepo.create({
      tenantId,
      mrn: scenario.mrn,
      dateOfBirth: scenario.dateOfBirth,
      gender: scenario.gender,
      fhirPatientId: null,
    });
  }
  patient.emiratesId = scenario.emiratesId;
  patient.fullName = scenario.patientName;
  patient.dateOfBirth = scenario.dateOfBirth;
  patient.gender = scenario.gender;
  patient = await patientRepo.save(patient);

  const coverageRepo = manager.getRepository(Coverage);
  const today = new Date();
  const { effectiveFrom, effectiveTo } = coveragePeriod(scenario.coverageWindow, today);
  let coverage = await coverageRepo.findOne({
    where: { tenantId, payerId: payer.id, memberIdHash: hashPhi(scenario.memberId) },
    relations: { payer: true, patient: true },
  });
  if (!coverage) {
    coverage = coverageRepo.create({
      tenantId,
      patientId: patient.id,
      patient,
      payerId: payer.id,
      payer,
      planName: null,
      networkStatus: NetworkStatus.UNKNOWN,
      effectiveFrom: null,
      effectiveTo: null,
      deductibleAed: null,
      deductibleRemainingAed: null,
      referralRequired: null,
      status: 'ACTIVE',
      fhirCoverageId: null,
    });
    coverage.memberId = scenario.memberId;
    coverage.policyNumber = null;
  }
  Object.assign(coverage, {
    patientId: patient.id,
    patient,
    planName: `MEDEXA-QA-SCENARIO-${scenario.planMarker}`,
    networkStatus: NetworkStatus.IN_NETWORK,
    effectiveFrom,
    effectiveTo,
    deductibleAed: '1000.00',
    deductibleRemainingAed: '400.00',
    referralRequired: false,
    status: scenario.coverageStatus,
  });
  coverage.memberId = scenario.memberId;
  coverage.policyNumber = null;
  await coverageRepo.save(coverage);

  return { emiratesId: scenario.emiratesId, mrn: scenario.mrn, key: scenario.key };
}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const dataSource = app.get(DataSource);
    await dataSource.transaction(async (manager) => {
      const facility = await manager.getRepository(Facility).findOne({
        where: { tenantId: FE_DEMO_TENANT_ID, code: FE_DEMO_FACILITY_CODE, active: true },
      });
      if (!facility) {
        throw new Error(
          `Demo facility ${FE_DEMO_FACILITY_CODE} missing for tenant ${FE_DEMO_TENANT_ID}. Run npm run fix:wp167-local first.`,
        );
      }

      const payerRepo = manager.getRepository(Payer);
      let payer = await payerRepo.findOne({ where: { payerCode: 'MOCK-QA' } });
      if (!payer) {
        payer = await payerRepo.save(
          payerRepo.create({ payerCode: 'MOCK-QA', name: 'Mock QA Payer', active: true }),
        );
      }

      const seeded = [];
      for (const scenario of ELIGIBILITY_QA_SCENARIOS) {
        seeded.push(await upsertScenarioPatient(manager, FE_DEMO_TENANT_ID, payer, scenario));
      }

      process.stdout.write(
        `${JSON.stringify({ tenantId: FE_DEMO_TENANT_ID, facility: FE_DEMO_FACILITY_CODE, patients: seeded }, null, 2)}\n`,
      );
    });
  } finally {
    await app.close();
  }
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
