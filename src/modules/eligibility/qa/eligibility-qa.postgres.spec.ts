import 'dotenv/config';
import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import { AppModule } from '../../../app.module';
import { User } from '../../accounts/entities/user.entity';
import { CheckInReadService } from '../../encounters/check-in-read.service';
import { Coverage } from '../../encounters/entities/coverage.entity';
import { Facility } from '../../encounters/entities/facility.entity';
import { Patient } from '../../encounters/entities/patient.entity';
import { Visit } from '../../encounters/entities/visit.entity';
import { EligibilityService } from '../eligibility.service';
import {
  AuthenticatedUser,
  EligibilityCheckResult,
  EligibilityCheckType,
  EligibilityOutcome,
  VisitType,
} from '../eligibility.types';
import { EligibilityBenefit } from '../entities/eligibility-benefit.entity';
import { EligibilityBypass } from '../entities/eligibility-bypass.entity';
import { EligibilityCandidate } from '../entities/eligibility-candidate.entity';
import { EligibilityCheck } from '../entities/eligibility-check.entity';
import { EligibilityCheckItem } from '../entities/eligibility-check-item.entity';
import { EligibilityReview } from '../entities/eligibility-review.entity';
import { EligibilityRoutingIntent } from '../entities/eligibility-routing-intent.entity';
import { hashPhi } from '../../../infrastructure/database/phi-crypto';
import { EligibilityQaSeeder } from './eligibility-qa-seeder.service';
import { ELIGIBILITY_QA_SCENARIOS } from './eligibility-qa-scenarios';

const databaseTest = process.env.ELIGIBILITY_DB_TESTS === 'true' ? describe : describe.skip;

databaseTest('Eligibility QA PostgreSQL matrix', () => {
  jest.setTimeout(120_000);

  let app: INestApplicationContext;
  const originalEnvironment: Record<string, string | undefined> = {};
  const runId = randomUUID().slice(0, 8);
  const ownedRuns: Array<{ tenantId: string; visitId: string; checkIds: string[] }> = [];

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
    try {
      if (app && ownedRuns.length) {
        const dataSource = app.get(DataSource);
        for (const owned of ownedRuns) {
          await cleanupOwnedOutcomeVisit(dataSource, owned);
        }
      }
    } finally {
      await app?.close();
      for (const [name, value] of Object.entries(originalEnvironment)) {
        restoreEnvironment(name, value);
      }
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
      if (scenario.key === 'EMERGENCY_BYPASS') continue;
      const patient = await patientRepository.findOneOrFail({
        where: { tenantId: seeded.tenantId, mrn: scenario.mrn },
      });
      let coverage = await coverageRepository.findOneOrFail({
        where: { tenantId: seeded.tenantId, patientId: patient.id },
        relations: { payer: true, patient: true },
      });
      coverage = await refreshScenarioCoverageDates(coverageRepository, coverage, scenario);
      const visitId = await createOwnedOutcomeVisit(dataSource, {
        tenantId: seeded.tenantId,
        userId: user.id,
        patient,
        coverage,
        scenario,
        runId,
      });
      const owned = { tenantId: seeded.tenantId, visitId, checkIds: [] as string[] };
      ownedRuns.push(owned);
      const initial = await eligibility.run(seeded.tenantId, visitId, actor);
      owned.checkIds.push(initial.id);
      rows.push({
        key: scenario.key,
        patientId: patient.id,
        coverageId: coverage.id,
        visitId,
        initialOutcome: initial.outcome,
        finalOutcome: initial.outcome,
        checkId: initial.id,
        checks: Object.fromEntries(initial.checks.map((check) => [check.type, check.result])),
      });
    }

    const bypassScenario = ELIGIBILITY_QA_SCENARIOS.find(
      (scenario) => scenario.key === 'EMERGENCY_BYPASS',
    )!;
    const bypassPatient = await patientRepository.findOneOrFail({
      where: { tenantId: seeded.tenantId, mrn: bypassScenario.mrn },
    });
    let bypassCoverage = await coverageRepository.findOneOrFail({
      where: { tenantId: seeded.tenantId, patientId: bypassPatient.id },
      relations: { payer: true, patient: true },
    });
    bypassCoverage = await refreshScenarioCoverageDates(
      coverageRepository,
      bypassCoverage,
      bypassScenario,
    );
    const bypassVisitId = await createOwnedOutcomeVisit(dataSource, {
      tenantId: seeded.tenantId,
      userId: user.id,
      patient: bypassPatient,
      coverage: bypassCoverage,
      scenario: bypassScenario,
      runId,
      emergency: true,
    });
    const ownedBypass = { tenantId: seeded.tenantId, visitId: bypassVisitId, checkIds: [] as string[] };
    ownedRuns.push(ownedBypass);
    const bypassInitial = await eligibility.run(seeded.tenantId, bypassVisitId, actor);
    ownedBypass.checkIds.push(bypassInitial.id);
    expect(bypassInitial.outcome).toBe(EligibilityOutcome.PENDING);
    await eligibility.bypass(
      seeded.tenantId,
      bypassVisitId,
      'Emergency trauma activation requires immediate care',
      actor,
    );
    const bypassFinal = {
      ...(await eligibility.current(seeded.tenantId, bypassVisitId)),
      idempotentReplay: false,
    };
    ownedBypass.checkIds.push(bypassFinal.id);
    rows.push({
      key: 'EMERGENCY_BYPASS',
      patientId: bypassPatient.id,
      coverageId: bypassCoverage.id,
      visitId: bypassVisitId,
      initialOutcome: bypassInitial.outcome,
      finalOutcome: bypassFinal.outcome,
      checkId: bypassFinal.id,
      checks: Object.fromEntries(bypassFinal.checks.map((check) => [check.type, check.result])),
    });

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

async function refreshScenarioCoverageDates(
  coverageRepository: Repository<Coverage>,
  coverage: Coverage,
  scenario: (typeof ELIGIBILITY_QA_SCENARIOS)[number],
): Promise<Coverage> {
  const today = new Date();
  const start = new Date(today);
  const end = new Date(today);
  if (scenario.coverageWindow === 'EXPIRED') {
    start.setUTCDate(start.getUTCDate() - 365);
    end.setUTCDate(end.getUTCDate() - 1);
  } else {
    start.setUTCDate(start.getUTCDate() - 30);
    end.setUTCDate(end.getUTCDate() + 30);
  }
  Object.assign(coverage, {
    planName: `MEDEXA-QA-SCENARIO-${scenario.planMarker}`,
    effectiveFrom: start.toISOString().slice(0, 10),
    effectiveTo: end.toISOString().slice(0, 10),
    status: scenario.coverageStatus,
  });
  return coverageRepository.save(coverage);
}

async function createOwnedOutcomeVisit(
  dataSource: DataSource,
  input: {
    tenantId: string;
    userId: string;
    patient: Patient;
    coverage: Coverage;
    scenario: (typeof ELIGIBILITY_QA_SCENARIOS)[number];
    runId: string;
    emergency?: boolean;
  },
): Promise<string> {
  const facility = await dataSource.getRepository(Facility).findOneOrFail({
    where: { tenantId: input.tenantId, code: 'QA-FACILITY' },
  });
  const registeredOn = new Date().toISOString().slice(0, 10);
  const departmentKey = `postgres-${input.scenario.key.toLowerCase()}-${input.runId}`;
  const visit = await dataSource.getRepository(Visit).save(
    dataSource.getRepository(Visit).create({
      tenantId: input.tenantId,
      patientId: input.patient.id,
      patient: input.patient,
      coverageId: input.coverage.id,
      coverage: input.coverage,
      facilityId: facility.code,
      department: `Postgres ${input.scenario.key} ${input.runId}`,
      departmentKey,
      visitType: input.emergency ? VisitType.EMERGENCY : input.scenario.visitType,
      requestedCptCode: input.scenario.requestedCptCode,
      serviceDescription: input.scenario.serviceDescription,
      benefitCategory: input.scenario.benefitCategory,
      serviceContextSource: 'MANUAL',
      registeredOn,
      checkedInAt: new Date(),
      checkedInBy: input.userId,
      eligibilityState: EligibilityOutcome.PENDING,
      eligibilityReference: null,
      bypassReason: null,
      bypassReconciledAt: null,
      closedAt: null,
    }),
  );
  return visit.id;
}

async function cleanupOwnedOutcomeVisit(
  dataSource: DataSource,
  owned: { tenantId: string; visitId: string; checkIds: string[] },
): Promise<void> {
  if (!owned.visitId) return;
  const checkRepo = dataSource.getRepository(EligibilityCheck);
  const checkIds = owned.checkIds.length
    ? owned.checkIds
    : (await checkRepo.find({ where: { tenantId: owned.tenantId, visitId: owned.visitId } }))
        .map((row) => row.id);
  if (checkIds.length) {
    await dataSource.getRepository(EligibilityReview).delete({
      tenantId: owned.tenantId,
      eligibilityCheckId: In(checkIds),
    });
    await dataSource.getRepository(EligibilityBypass).delete({
      tenantId: owned.tenantId,
      visitId: owned.visitId,
    });
    await dataSource.getRepository(EligibilityRoutingIntent).delete({
      tenantId: owned.tenantId,
      eligibilityCheckId: In(checkIds),
    });
    await dataSource.getRepository(EligibilityCandidate).delete({
      tenantId: owned.tenantId,
      eligibilityCheckId: In(checkIds),
    });
    await dataSource.getRepository(EligibilityBenefit).delete({
      tenantId: owned.tenantId,
      eligibilityCheckId: In(checkIds),
    });
    await dataSource.getRepository(EligibilityCheckItem).delete({
      tenantId: owned.tenantId,
      eligibilityCheckId: In(checkIds),
    });
    await checkRepo.delete({ tenantId: owned.tenantId, visitId: owned.visitId });
  } else {
    await dataSource.getRepository(EligibilityBypass).delete({
      tenantId: owned.tenantId,
      visitId: owned.visitId,
    });
    await dataSource.getRepository(EligibilityReview).delete({
      tenantId: owned.tenantId,
      visitId: owned.visitId,
    });
  }
  await dataSource.getRepository(Visit).delete({ tenantId: owned.tenantId, id: owned.visitId });
}
