import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { DataSource, EntityManager, In, QueryRunner } from 'typeorm';
import { AppModule } from '../../app.module';
import { Tenant } from '../../modules/accounts/entities/tenant.entity';
import { CheckInReadService } from '../../modules/encounters/check-in-read.service';
import { Coverage } from '../../modules/encounters/entities/coverage.entity';
import { Facility } from '../../modules/encounters/entities/facility.entity';
import { Patient } from '../../modules/encounters/entities/patient.entity';
import { Payer } from '../../modules/encounters/entities/payer.entity';
import {
  ELIGIBILITY_QA_SCENARIOS,
  EligibilityQaSeeder,
} from '../../modules/eligibility/qa/eligibility-qa-seeder.service';
import { NetworkStatus } from '../../modules/eligibility/eligibility.types';

const databaseTest = process.env.ELIGIBILITY_DB_TESTS === 'true' ? describe : describe.skip;

databaseTest('Check-In PostgreSQL integration', () => {
  jest.setTimeout(60_000);

  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      url: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL,
      entities: [Tenant, Patient, Facility, Payer, Coverage],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
  });

  afterAll(async () => dataSource.destroy());

  describe('tenant-scoped read service', () => {
    let runner: QueryRunner;
    let manager: EntityManager;
    let service: CheckInReadService;
    let tenantA: Tenant;
    let tenantB: Tenant;
    let patientA: Patient;

    beforeEach(async () => {
      runner = dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      manager = runner.manager;
      const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const tenants = manager.getRepository(Tenant);
      tenantA = await tenants.save(tenants.create({ name: 'Check-In A', slug: `check-in-a-${suffix}`, status: 'ACTIVE' }));
      tenantB = await tenants.save(tenants.create({ name: 'Check-In B', slug: `check-in-b-${suffix}`, status: 'ACTIVE' }));

      const patients = manager.getRepository(Patient);
      patientA = patients.create({
        tenantId: tenantA.id, mrn: `QA-A-${suffix}`, dateOfBirth: '1990-01-01',
        gender: 'Male', fhirPatientId: null,
      });
      patientA.emiratesId = '784-1990-0000000-0';
      patientA.fullName = 'Synthetic Eligibility Patient';
      patientA = await patients.save(patientA);
      const patientB = patients.create({
        tenantId: tenantB.id, mrn: `QA-B-${suffix}`, dateOfBirth: '1991-01-01',
        gender: 'Female', fhirPatientId: null,
      });
      patientB.emiratesId = '784-1991-0000001-1';
      patientB.fullName = 'Other Tenant Patient';
      await patients.save(patientB);

      const facilities = manager.getRepository(Facility);
      await facilities.save([
        facilities.create({ tenantId: tenantA.id, code: 'QA-FACILITY', name: 'Medexa QA Facility', active: true }),
        facilities.create({ tenantId: tenantA.id, code: 'QA-INACTIVE', name: 'Inactive QA Facility', active: false }),
        facilities.create({ tenantId: tenantB.id, code: 'OTHER-FACILITY', name: 'Other Tenant Facility', active: true }),
      ]);

      const payers = manager.getRepository(Payer);
      const payer = await payers.save(payers.create({ payerCode: `MOCK-${suffix}`, name: 'Mock QA Payer', active: true }));
      const coverage = manager.getRepository(Coverage).create({
        tenantId: tenantA.id, patientId: patientA.id, patient: patientA,
        payerId: payer.id, payer, planName: 'MEDEXA-QA-SCENARIO-ELIGIBLE',
        networkStatus: NetworkStatus.IN_NETWORK, effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31',
        deductibleAed: '1000.00', deductibleRemainingAed: '400.00', referralRequired: false,
        status: 'ACTIVE', fhirCoverageId: null,
      });
      coverage.memberId = 'QA-MEMBER-0001';
      coverage.policyNumber = null;
      await manager.getRepository(Coverage).save(coverage);

      service = new CheckInReadService(
        manager.getRepository(Patient),
        manager.getRepository(Facility),
        manager.getRepository(Coverage),
      );
    });

    afterEach(async () => {
      await runner.rollbackTransaction();
      await runner.release();
    });

    it('resolves the preferred QA Emirates ID from PostgreSQL', async () => {
      await expect(service.lookupPatientByEmiratesId(tenantA.id, '784-1990-0000000-0')).resolves.toEqual({
        id: patientA.id,
        name: { text: 'Synthetic Eligibility Patient' },
        birthDate: '1990-01-01',
        gender: 'Male',
      });
    });

    it('returns the same 404 contract when a patient is absent', async () => {
      await expect(service.lookupPatientByEmiratesId(tenantA.id, '784-1999-9999999-9'))
        .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
    });

    it('returns 404 instead of leaking a patient across tenants', async () => {
      await expect(service.lookupPatientByEmiratesId(tenantB.id, '784-1990-0000000-0'))
        .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
    });

    it('filters active Facilities and excludes another tenant deterministically', async () => {
      await expect(service.listFacilities(tenantA.id, true)).resolves.toEqual([
        { id: 'QA-FACILITY', name: 'Medexa QA Facility' },
      ]);
    });

    it('returns frontend-compatible Coverage fields from the real encrypted entity', async () => {
      const result = await service.listCoverages(tenantA.id, patientA.id);
      expect(result).toEqual({ data: [{
        rowId: expect.any(String),
        payer: { code: expect.stringMatching(/^MOCK-/), name: 'Mock QA Payer' },
        member: { masked: '**********0001' },
        status: 'ACTIVE', planName: 'MEDEXA-QA-SCENARIO-ELIGIBLE',
        period: { start: '2026-01-01', end: '2026-12-31' },
      }] });
    });

    it('does not expose whether another tenant owns a Coverage patientId', async () => {
      await expect(service.listCoverages(tenantB.id, patientA.id))
        .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
    });
  });

  it('seeds all five explicit scenario IDs idempotently', async () => {
    const original = {
      deployment: process.env.DEPLOYMENT_ENVIRONMENT,
      qa: process.env.ELIGIBILITY_QA_MODE,
      payer: process.env.PAYER_PROVIDER,
    };
    process.env.DEPLOYMENT_ENVIRONMENT = 'test';
    process.env.ELIGIBILITY_QA_MODE = 'true';
    process.env.PAYER_PROVIDER = 'mock';
    const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
    try {
      const seeder = app.get(EligibilityQaSeeder);
      const first = await seeder.seed('eligibility-qa');
      const repository = app.get(DataSource).getRepository(Patient);
      const firstRows = await repository.find({
        where: { tenantId: first.tenantId, mrn: In(ELIGIBILITY_QA_SCENARIOS.map((item) => item.mrn)) },
        order: { mrn: 'ASC' },
      });
      const second = await seeder.seed('eligibility-qa');
      const secondRows = await repository.find({
        where: { tenantId: second.tenantId, mrn: In(ELIGIBILITY_QA_SCENARIOS.map((item) => item.mrn)) },
        order: { mrn: 'ASC' },
      });

      expect(second.visitIds).toEqual(first.visitIds);
      expect(secondRows.map((row) => row.id)).toEqual(firstRows.map((row) => row.id));
      expect(secondRows.map((row) => row.emiratesId)).toEqual(
        ELIGIBILITY_QA_SCENARIOS.map((item) => item.emiratesId),
      );
    } finally {
      await app.close();
      restoreEnvironment('DEPLOYMENT_ENVIRONMENT', original.deployment);
      restoreEnvironment('ELIGIBILITY_QA_MODE', original.qa);
      restoreEnvironment('PAYER_PROVIDER', original.payer);
    }
  });
});

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
