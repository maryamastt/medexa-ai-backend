import 'dotenv/config';
import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource, In, IsNull } from 'typeorm';
import { AppModule } from '../../../app.module';
import { User } from '../../accounts/entities/user.entity';
import { CheckInReadService } from '../../encounters/check-in-read.service';
import { Coverage } from '../../encounters/entities/coverage.entity';
import { Patient } from '../../encounters/entities/patient.entity';
import { Visit } from '../../encounters/entities/visit.entity';
import { EligibilityService } from '../eligibility.service';
import {
  AuthenticatedUser,
  EligibilityCheckResult,
  EligibilityCheckType,
  EligibilityOutcome,
} from '../eligibility.types';
import { EligibilityBypass } from '../entities/eligibility-bypass.entity';
import { EligibilityCandidate } from '../entities/eligibility-candidate.entity';
import { EligibilityCheck } from '../entities/eligibility-check.entity';
import { EligibilityReview } from '../entities/eligibility-review.entity';
import { hashPhi } from '../../../infrastructure/database/phi-crypto';
import { EligibilityQaSeeder } from './eligibility-qa-seeder.service';
import { ELIGIBILITY_QA_SCENARIOS } from './eligibility-qa-scenarios';

const databaseTest = process.env.ELIGIBILITY_DB_TESTS === 'true' ? describe : describe.skip;

databaseTest('Eligibility QA PostgreSQL matrix', () => {
  jest.setTimeout(120_000);

  let app: INestApplicationContext;
  const originalEnvironment: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const name of ['DEPLOYMENT_ENVIRONMENT', 'ELIGIBILITY_QA_MODE', 'PAYER_PROVIDER']) {
      originalEnvironment[name] = process.env[name];
    }
    process.env.DEPLOYMENT_ENVIRONMENT = 'test';
    process.env.ELIGIBILITY_QA_MODE = 'true';
    process.env.PAYER_PROVIDER = 'mock';
    app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  });

  afterAll(async () => {
    await app?.close();
    for (const [name, value] of Object.entries(originalEnvironment)) {
      restoreEnvironment(name, value);
    }
  });

  it('upserts five distinct PHI-backed lookup contexts idempotently', async () => {
    const seeder = app.get(EligibilityQaSeeder);
    const dataSource = app.get(DataSource);
    const patientRepository = dataSource.getRepository(Patient);
    const coverageRepository = dataSource.getRepository(Coverage);
    const visitRepository = dataSource.getRepository(Visit);
    const reads = app.get(CheckInReadService);

    const first = await seeder.seed('eligibility-qa');
    const firstPatients = await patientRepository.find({
      where: {
        tenantId: first.tenantId,
        mrn: In(ELIGIBILITY_QA_SCENARIOS.map((scenario) => scenario.mrn)),
      },
      order: { mrn: 'ASC' },
    });
    const firstCoverages = await coverageRepository.find({
      where: {
        tenantId: first.tenantId,
        patientId: In(firstPatients.map((patient) => patient.id)),
      },
      order: { patientId: 'ASC' },
    });

    expect(firstPatients).toHaveLength(5);
    expect(firstCoverages).toHaveLength(5);
    expect(new Set(first.visitIds).size).toBe(5);

    for (const scenario of ELIGIBILITY_QA_SCENARIOS) {
      const patient = firstPatients.find((row) => row.mrn === scenario.mrn);
      expect(patient).toBeDefined();
      expect(patient?.emiratesIdHash).toBe(hashPhi(scenario.emiratesId));
      expect(patient?.emiratesId).toBe(scenario.emiratesId);
      await expect(
        reads.lookupPatientByEmiratesId(first.tenantId, scenario.emiratesId),
      ).resolves.toMatchObject({ id: patient?.id, name: { text: scenario.patientName } });
    }

    const second = await seeder.seed('eligibility-qa');
    const secondPatients = await patientRepository.find({
      where: {
        tenantId: second.tenantId,
        mrn: In(ELIGIBILITY_QA_SCENARIOS.map((scenario) => scenario.mrn)),
      },
      order: { mrn: 'ASC' },
    });
    const secondCoverages = await coverageRepository.find({
      where: {
        tenantId: second.tenantId,
        patientId: In(secondPatients.map((patient) => patient.id)),
      },
      order: { patientId: 'ASC' },
    });
    const secondVisits = await visitRepository.findBy({
      tenantId: second.tenantId,
      id: In(second.visitIds),
    });

    expect(second.tenantId).toBe(first.tenantId);
    expect(secondPatients.map((row) => row.id)).toEqual(firstPatients.map((row) => row.id));
    expect(secondCoverages.map((row) => row.id).sort()).toEqual(
      firstCoverages.map((row) => row.id).sort(),
    );
    expect(second.visitIds).toEqual(first.visitIds);
    expect(secondVisits).toHaveLength(5);
  });

  it('derives the five canonical outcomes from corrected QA facts', async () => {
    const seeded = await app.get(EligibilityQaSeeder).seed('eligibility-qa');
    const dataSource = app.get(DataSource);
    const eligibility = app.get(EligibilityService);
    const patientRepository = dataSource.getRepository(Patient);
    const coverageRepository = dataSource.getRepository(Coverage);
    const visitRepository = dataSource.getRepository(Visit);
    const user = await dataSource.getRepository(User).findOneOrFail({
      where: { cognitoSub: seeded.userSub },
    });
    const actor: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      tenant: { id: seeded.tenantId, name: 'Eligibility QA', slug: 'eligibility-qa' },
      role: { name: 'ELIGIBILITY_QA_ADMIN' },
      permissions: ['eligibility:read', 'eligibility:run', 'eligibility:bypass'],
    };
    const rows: Array<{
      key: string;
      patientId: string;
      coverageId: string;
      visitId: string;
      initialOutcome: EligibilityOutcome;
      finalOutcome: EligibilityOutcome;
      checkId: string;
      checks: Record<string, EligibilityCheckResult>;
    }> = [];

    for (const scenario of ELIGIBILITY_QA_SCENARIOS) {
      const patient = await patientRepository.findOneOrFail({
        where: { tenantId: seeded.tenantId, mrn: scenario.mrn },
      });
      const coverage = await coverageRepository.findOneOrFail({
        where: { tenantId: seeded.tenantId, patientId: patient.id },
      });
      const visit = await visitRepository.findOneOrFail({
        where: {
          tenantId: seeded.tenantId,
          patientId: patient.id,
          coverageId: coverage.id,
          departmentKey: scenario.departmentKey,
        },
      });
      const initial = await eligibility.run(seeded.tenantId, visit.id, actor);
      let final = initial;
      if (scenario.key === 'EMERGENCY_BYPASS') {
        expect(initial.outcome).toBe(EligibilityOutcome.PENDING);
        await eligibility.bypass(
          seeded.tenantId,
          visit.id,
          'Emergency trauma activation requires immediate care',
          actor,
        );
        final = { ...(await eligibility.current(seeded.tenantId, visit.id)), idempotentReplay: false };
      }
      rows.push({
        key: scenario.key,
        patientId: patient.id,
        coverageId: coverage.id,
        visitId: visit.id,
        initialOutcome: initial.outcome,
        finalOutcome: final.outcome,
        checkId: final.id,
        checks: Object.fromEntries(final.checks.map((check) => [check.type, check.result])),
      });
    }

    expect(new Set(rows.map((row) => row.patientId)).size).toBe(5);
    expect(new Set(rows.map((row) => row.coverageId)).size).toBe(5);
    expect(new Set(rows.map((row) => row.visitId)).size).toBe(5);
    expect(rows.map(({ key, finalOutcome }) => ({ key, finalOutcome }))).toEqual([
      { key: 'ELIGIBLE', finalOutcome: EligibilityOutcome.ELIGIBLE },
      { key: 'NOT_ELIGIBLE', finalOutcome: EligibilityOutcome.NOT_ELIGIBLE },
      { key: 'AMBIGUOUS', finalOutcome: EligibilityOutcome.AMBIGUOUS },
      { key: 'PENDING', finalOutcome: EligibilityOutcome.PENDING },
      { key: 'EMERGENCY_BYPASS', finalOutcome: EligibilityOutcome.BYPASSED },
    ]);

    const eligible = rows.find((row) => row.key === 'ELIGIBLE')!;
    expect(Object.values(eligible.checks)).toEqual([
      EligibilityCheckResult.PASS,
      EligibilityCheckResult.PASS,
      EligibilityCheckResult.PASS,
      EligibilityCheckResult.PASS,
    ]);

    const notEligible = rows.find((row) => row.key === 'NOT_ELIGIBLE')!;
    expect(notEligible.checks).toMatchObject({
      [EligibilityCheckType.MEMBERSHIP_ACTIVE]: EligibilityCheckResult.PASS,
      [EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE]: EligibilityCheckResult.FAIL,
      [EligibilityCheckType.DEMOGRAPHIC_MATCH]: EligibilityCheckResult.PASS,
      [EligibilityCheckType.PROCEDURE_COVERED]: EligibilityCheckResult.PASS,
    });

    const ambiguous = rows.find((row) => row.key === 'AMBIGUOUS')!;
    expect(Object.values(ambiguous.checks)).toEqual([
      EligibilityCheckResult.AMBIGUOUS,
      EligibilityCheckResult.AMBIGUOUS,
      EligibilityCheckResult.AMBIGUOUS,
      EligibilityCheckResult.AMBIGUOUS,
    ]);
    await expect(dataSource.getRepository(EligibilityCandidate).count({
      where: { tenantId: seeded.tenantId, eligibilityCheckId: ambiguous.checkId },
    })).resolves.toBe(2);
    await expect(dataSource.getRepository(EligibilityReview).count({
      where: {
        tenantId: seeded.tenantId,
        visitId: ambiguous.visitId,
        eligibilityCheckId: ambiguous.checkId,
        status: 'OPEN',
      },
    })).resolves.toBe(1);

    const pending = rows.find((row) => row.key === 'PENDING')!;
    const pendingCurrent = await eligibility.current(seeded.tenantId, pending.visitId);
    const pendingHistoryBefore = await eligibility.history(seeded.tenantId, pending.visitId);
    await eligibility.current(seeded.tenantId, pending.visitId);
    const pendingHistoryAfter = await eligibility.history(seeded.tenantId, pending.visitId);
    expect(pendingCurrent.completedAt).toBeNull();
    expect(pendingCurrent.retry).toMatchObject({
      attempt: 1,
      backoffSeconds: 30,
      errorCode: 'PAYER_TIMEOUT',
    });
    expect(pendingHistoryAfter.map((item) => item.id)).toEqual(
      pendingHistoryBefore.map((item) => item.id),
    );
    await expect(dataSource.getRepository(EligibilityCheck).count({
      where: { tenantId: seeded.tenantId, visitId: pending.visitId, isCurrent: true },
    })).resolves.toBe(1);

    const bypassed = rows.find((row) => row.key === 'EMERGENCY_BYPASS')!;
    expect(bypassed.initialOutcome).toBe(EligibilityOutcome.PENDING);
    const bypass = await dataSource.getRepository(EligibilityBypass).findOneOrFail({
      where: { tenantId: seeded.tenantId, visitId: bypassed.visitId, reconciledAt: IsNull() },
    });
    expect(bypass).toMatchObject({
      justification: 'Emergency trauma activation requires immediate care',
      authorizedBy: actor.id,
      reconciledAt: null,
    });
  });
});

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
