/**
 * WP-168 real PostgreSQL acceptance: Orthopaedics vs Physiotherapy same-day
 * Eligibility must produce distinct Visits and EligibilityChecks.
 *
 * Runs when DATABASE_URL is set. Creates only tagged QA rows and deletes them.
 */
import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { DataSource, In } from 'typeorm';
import { AppModule } from '../../app.module';
import { Permission } from '../accounts/entities/permission.entity';
import { RolePermission } from '../accounts/entities/role-permission.entity';
import { Role } from '../accounts/entities/role.entity';
import { Tenant } from '../accounts/entities/tenant.entity';
import { User } from '../accounts/entities/user.entity';
import { Coverage } from '../encounters/entities/coverage.entity';
import { Facility } from '../encounters/entities/facility.entity';
import { Patient } from '../encounters/entities/patient.entity';
import { Payer } from '../encounters/entities/payer.entity';
import { Visit } from '../encounters/entities/visit.entity';
import { EligibilityService } from './eligibility.service';
import {
  AuthenticatedUser,
  EligibilityOutcome,
  NetworkStatus,
  VisitType,
  canProceed,
} from './eligibility.types';
import { EligibilityBenefit } from './entities/eligibility-benefit.entity';
import { EligibilityBypass } from './entities/eligibility-bypass.entity';
import { EligibilityCandidate } from './entities/eligibility-candidate.entity';
import { EligibilityCheck } from './entities/eligibility-check.entity';
import { EligibilityCheckItem } from './entities/eligibility-check-item.entity';
import { EligibilityReview } from './entities/eligibility-review.entity';
import { EligibilityRoutingIntent } from './entities/eligibility-routing-intent.entity';
import { buildCaseEligibilityHandoff } from './services/eligibility-case-handoff';
import { PrismaService } from '../../infrastructure/database/prisma.service';

const runPostgres = Boolean(process.env.DATABASE_URL);
const databaseTest = runPostgres ? describe : describe.skip;

databaseTest('WP-168 PostgreSQL department-scoped Eligibility', () => {
  jest.setTimeout(180_000);

  let app: INestApplicationContext;
  let dataSource: DataSource;
  let eligibility: EligibilityService;
  let schemaReady = false;
  const originalEnvironment: Record<string, string | undefined> = {};
  const runId = randomUUID().slice(0, 8);
  const tenantSlug = `wp168-qa-${runId}`;
  const payerCode = `MOCK-WP168-${runId}`;
  const cognitoSub = `wp168-qa-${runId}`;
  const owned = {
    tenantId: '' as string,
    payerId: '' as string,
    userId: '' as string,
    patientId: '' as string,
    coverageId: '' as string,
    facilityId: '' as string,
    visitOrthoId: '' as string,
    visitPhysioId: '' as string,
    checkOrthoId: '' as string,
    checkPhysioId: '' as string,
  };

  beforeAll(async () => {
    for (const name of ['DEPLOYMENT_ENVIRONMENT', 'ELIGIBILITY_QA_MODE', 'PAYER_PROVIDER', 'PRISMA_ENABLE_IN_JEST'] as const) {
      originalEnvironment[name] = process.env[name];
    }
    process.env.DEPLOYMENT_ENVIRONMENT = 'test';
    process.env.ELIGIBILITY_QA_MODE = 'true';
    process.env.PAYER_PROVIDER = 'mock';
    // Nest PrismaService is disabled under Jest by default; WP-168 needs the
    // canonical Visit sync path (EligibilityDownstreamHandoffService).
    process.env.PRISMA_ENABLE_IN_JEST = 'true';
    app = await NestFactory.createApplicationContext(AppModule, { logger: false });
    dataSource = app.get(DataSource);
    eligibility = app.get(EligibilityService);
    const prisma = app.get(PrismaService);
    const prismaReady = await prisma.ensureConnected();
    try {
      await dataSource.query('SELECT 1 FROM users LIMIT 1');
      schemaReady = prismaReady;
      if (!prismaReady) {
        console.warn('[wp168] Prisma not connected — skipping DB tests');
      }
    } catch {
      schemaReady = false;
      console.warn('[wp168] DATABASE_URL set but TypeORM schema missing — skipping DB tests');
    }
  });

  afterAll(async () => {
    try {
      if (dataSource?.isInitialized && owned.tenantId) {
        await cleanupOwnedRows(dataSource, owned, payerCode, cognitoSub);
      }
    } finally {
      await app?.close();
      for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('creates Orthopaedics E1 and Physiotherapy E2 as distinct DB-backed checks', async () => {
    if (!schemaReady) return;
    const fixture = await seedOwnedFixture(dataSource, {
      runId, tenantSlug, payerCode, cognitoSub,
    });
    Object.assign(owned, fixture);

    const actor = await actorFor(dataSource, fixture.tenantId, cognitoSub);
    const e1 = await eligibility.run(fixture.tenantId, fixture.visitOrthoId, actor, 'eligible');
    const e2 = await eligibility.run(fixture.tenantId, fixture.visitPhysioId, actor, 'eligible');
    owned.checkOrthoId = e1.id;
    owned.checkPhysioId = e2.id;

    const visitRepo = dataSource.getRepository(Visit);
    const checkRepo = dataSource.getRepository(EligibilityCheck);
    const visit1 = await visitRepo.findOneOrFail({ where: { tenantId: fixture.tenantId, id: fixture.visitOrthoId } });
    const visit2 = await visitRepo.findOneOrFail({ where: { tenantId: fixture.tenantId, id: fixture.visitPhysioId } });
    const check1 = await checkRepo.findOneOrFail({ where: { tenantId: fixture.tenantId, id: e1.id } });
    const check2 = await checkRepo.findOneOrFail({ where: { tenantId: fixture.tenantId, id: e2.id } });

    expect(visit1.id).not.toBe(visit2.id);
    expect(check1.id).not.toBe(check2.id);
    expect(check1.visitId).toBe(visit1.id);
    expect(check2.visitId).toBe(visit2.id);
    expect(check1.department).toBe('Orthopaedics');
    expect(check2.department).toBe('Physiotherapy');
    expect(visit1.eligibilityReference).toBe(e1.id);
    expect(visit2.eligibilityReference).toBe(e2.id);
    expect(visit2.eligibilityReference).not.toBe(e1.id);
    expect(e1.outcome).toBe(EligibilityOutcome.ELIGIBLE);
    expect(e2.outcome).toBe(EligibilityOutcome.ELIGIBLE);

    const history1 = await eligibility.history(fixture.tenantId, visit1.id);
    const history2 = await eligibility.history(fixture.tenantId, visit2.id);
    expect(history1.map((row) => row.id)).toContain(e1.id);
    expect(history2.map((row) => row.id)).toContain(e2.id);
    expect(history2.map((row) => row.id)).not.toContain(e1.id);

    // Report anchors for acceptance (IDs only — no secrets)
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({
      WP168_VISIT1: visit1.id,
      WP168_E1: e1.id,
      WP168_VISIT2: visit2.id,
      WP168_E2: e2.id,
    }));
  });

  it('same Visit + department current/read does not create an unrelated duplicate', async () => {
    if (!schemaReady) return;
    const actor = await actorFor(dataSource, owned.tenantId, cognitoSub);
    const before = await dataSource.getRepository(EligibilityCheck).count({
      where: { tenantId: owned.tenantId, visitId: owned.visitOrthoId },
    });
    const currentA = await eligibility.current(owned.tenantId, owned.visitOrthoId);
    const currentB = await eligibility.current(owned.tenantId, owned.visitOrthoId);
    const replay = await eligibility.run(owned.tenantId, owned.visitOrthoId, actor, 'eligible', `wp168-idem-${runId}`);
    const replayAgain = await eligibility.run(owned.tenantId, owned.visitOrthoId, actor, 'inactive_member', `wp168-idem-${runId}`);
    const after = await dataSource.getRepository(EligibilityCheck).count({
      where: { tenantId: owned.tenantId, visitId: owned.visitOrthoId },
    });

    expect(currentA.id).toBe(owned.checkOrthoId);
    expect(currentB.id).toBe(currentA.id);
    expect(replay.id).toBe(replayAgain.id);
    expect(replay.idempotentReplay).toBe(false);
    expect(replayAgain.idempotentReplay).toBe(true);
    expect(after).toBe(before + 1);
  });

  it('proves five-outcome gating and cross-department isolation from DB rows', async () => {
    if (!schemaReady) return;
    expect(canProceed(EligibilityOutcome.ELIGIBLE)).toBe(true);
    expect(canProceed(EligibilityOutcome.BYPASSED)).toBe(true);
    expect(canProceed(EligibilityOutcome.PENDING)).toBe(false);
    expect(canProceed(EligibilityOutcome.NOT_ELIGIBLE)).toBe(false);
    expect(canProceed(EligibilityOutcome.AMBIGUOUS)).toBe(false);

    const actor = await actorFor(dataSource, owned.tenantId, cognitoSub);
    const visitRepo = dataSource.getRepository(Visit);
    const coverageRepo = dataSource.getRepository(Coverage);

    // Clear plan markers so x-eligibility-scenario headers control the mock payer.
    await coverageRepo.update({ id: owned.coverageId }, { planName: null });

    // Orthopaedics PENDING must not satisfy Physiotherapy
    await eligibility.run(owned.tenantId, owned.visitOrthoId, actor, 'timeout');
    const orthoPending = await visitRepo.findOneOrFail({ where: { id: owned.visitOrthoId } });
    // Canonical Prisma sync writes PascalCase; TypeORM may still expose either form.
    expect(['PENDING', 'Pending']).toContain(orthoPending.eligibilityState);
    expect(canProceed(orthoPending.eligibilityState)).toBe(false);
    const physioStill = await eligibility.current(owned.tenantId, owned.visitPhysioId);
    expect(physioStill.id).toBe(owned.checkPhysioId);
    expect(physioStill.outcome).toBe(EligibilityOutcome.ELIGIBLE);

    // Orthopaedics AMBIGUOUS resolve must not mutate Physiotherapy E2
    const ambiguous = await eligibility.run(owned.tenantId, owned.visitOrthoId, actor, 'multiple_records');
    expect(ambiguous.outcome).toBe(EligibilityOutcome.AMBIGUOUS);
    const inbox = await eligibility.reviewerInbox(owned.tenantId);
    expect(inbox.some((row) => row.visitId === owned.visitOrthoId && row.department === 'Orthopaedics')).toBe(true);
    await eligibility.resolve(
      owned.tenantId, owned.visitOrthoId, ambiguous.candidates[0].id,
      actor, 'Ortho match', ambiguous.id,
    );
    const physioAfterResolve = await eligibility.current(owned.tenantId, owned.visitPhysioId);
    expect(physioAfterResolve.id).toBe(owned.checkPhysioId);
    expect(physioAfterResolve.department).toBe('Physiotherapy');

    // Orthopaedics emergency bypass does not bypass Physiotherapy
    await visitRepo.update({ id: owned.visitOrthoId }, { visitType: VisitType.EMERGENCY });
    await eligibility.run(owned.tenantId, owned.visitOrthoId, actor, 'timeout');
    await eligibility.bypass(owned.tenantId, owned.visitOrthoId, 'Trauma activation required now.', actor);
    const orthoBypassed = await visitRepo.findOneOrFail({ where: { id: owned.visitOrthoId } });
    expect(['BYPASSED', 'Bypassed']).toContain(orthoBypassed.eligibilityState);
    expect(canProceed(orthoBypassed.eligibilityState)).toBe(true);
    const physioBlocked = await eligibility.run(owned.tenantId, owned.visitPhysioId, actor, 'inactive_member');
    expect(physioBlocked.outcome).toBe(EligibilityOutcome.NOT_ELIGIBLE);
    expect(canProceed(physioBlocked.outcome)).toBe(false);
    expect(physioBlocked.id).not.toBe(orthoBypassed.eligibilityReference);

    // Handoff contract: Case from Visit2 must use current Physio check, never Ortho E1
    const physioVisit = await visitRepo.findOneOrFail({ where: { id: owned.visitPhysioId } });
    const physioCheck = await dataSource.getRepository(EligibilityCheck).findOneOrFail({
      where: { tenantId: owned.tenantId, visitId: owned.visitPhysioId, isCurrent: true },
    });
    const handoff = buildCaseEligibilityHandoff(
      {
        id: physioVisit.id,
        department: physioVisit.department,
        eligibilityReference: physioVisit.eligibilityReference,
        eligibilityState: physioVisit.eligibilityState,
      },
      {
        id: physioCheck.id,
        visitId: physioCheck.visitId,
        department: physioCheck.department,
        outcome: physioCheck.outcome,
        caseId: physioCheck.caseId,
      },
    );
    expect(handoff.eligibilityReference).toBe(physioCheck.id);
    expect(handoff.eligibilityReference).not.toBe(owned.checkOrthoId);
    expect(handoff.department).toBe('Physiotherapy');
  });

  it('cleans only WP-168 owned rows leaving zero remaining', async () => {
    if (!schemaReady) return;
    await cleanupOwnedRows(dataSource, owned, payerCode, cognitoSub);
    const remaining = await countOwnedRows(dataSource, owned.tenantId, payerCode, cognitoSub);
    expect(remaining).toEqual({
      visits: 0,
      checks: 0,
      patients: 0,
      coverages: 0,
      facilities: 0,
      users: 0,
      tenants: 0,
      payers: 0,
    });
    owned.tenantId = '';
  });
});

async function actorFor(dataSource: DataSource, tenantId: string, cognitoSub: string): Promise<AuthenticatedUser> {
  const user = await dataSource.getRepository(User).findOneOrFail({ where: { cognitoSub } });
  return {
    id: user.id,
    email: user.email,
    tenant: { id: tenantId, name: 'WP168 QA', slug: 'wp168' },
    role: { name: 'ELIGIBILITY_QA_ADMIN' },
    permissions: ['eligibility:read', 'eligibility:run', 'eligibility:bypass'],
  };
}

async function seedOwnedFixture(
  dataSource: DataSource,
  opts: { runId: string; tenantSlug: string; payerCode: string; cognitoSub: string },
) {
  return dataSource.transaction(async (manager) => {
    const now = new Date();
    const tenant = await manager.getRepository(Tenant).save(
      manager.getRepository(Tenant).create({
        id: randomUUID(),
        name: `WP168 QA ${opts.runId}`,
        slug: opts.tenantSlug,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      }),
    );
    // Facility/Visit FKs reference Prisma `tenant`, while TypeORM Tenant maps to legacy `tenants`.
    await manager.query(
      `INSERT INTO tenant (id, name, slug, status, region, settings, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, $4, 'me-central-1', '{}'::jsonb, $5::timestamptz, $5::timestamptz)
       ON CONFLICT (id) DO NOTHING`,
      [tenant.id, tenant.name, tenant.slug, tenant.status, now.toISOString()],
    );

    let role = await manager.getRepository(Role).findOne({ where: { name: 'ELIGIBILITY_QA_ADMIN' } });
    if (!role) {
      role = await manager.getRepository(Role).save(
        manager.getRepository(Role).create({
          id: randomUUID(),
          name: 'ELIGIBILITY_QA_ADMIN',
          isActive: true,
        }),
      );
    }
    for (const name of ['eligibility:read', 'eligibility:run', 'eligibility:bypass'] as const) {
      let permission = await manager.getRepository(Permission).findOne({ where: { name } });
      if (!permission) {
        permission = await manager.getRepository(Permission).save(
          manager.getRepository(Permission).create({
            id: randomUUID(),
            name,
            description: name,
          }),
        );
      }
      const mapping = await manager.getRepository(RolePermission).findOne({
        where: { role: { id: role.id }, permission: { id: permission.id } },
        relations: { role: true, permission: true },
      });
      if (!mapping) {
        await manager.getRepository(RolePermission).save(
          manager.getRepository(RolePermission).create({ id: randomUUID(), role, permission }),
        );
      }
    }

    const user = await manager.getRepository(User).save(
      manager.getRepository(User).create({
        id: randomUUID(),
        cognitoSub: opts.cognitoSub,
        email: `wp168.${opts.runId}@medexa.local`,
        firstName: 'WP168',
        lastName: 'QA',
        tenant,
        role,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      }),
    );
    // Visit.checked_in_by FK references Prisma `app_user`, not legacy `users`.
    await manager.query(
      `INSERT INTO app_user (
         id, tenant_id, cognito_sub, email, display_name, status, mfa_enabled,
         created_by, updated_by, created_at, updated_at
       ) VALUES (
         $1::uuid, $2::uuid, $3, $4, $5, 'ACTIVE', false,
         '', '', $6::timestamptz, $6::timestamptz
       )
       ON CONFLICT (id) DO NOTHING`,
      [
        user.id,
        tenant.id,
        user.cognitoSub,
        user.email,
        `${user.firstName} ${user.lastName}`,
        now.toISOString(),
      ],
    );

    const facility = await manager.getRepository(Facility).save(
      manager.getRepository(Facility).create({
        id: randomUUID(),
        tenantId: tenant.id,
        code: `WP168-FAC-${opts.runId}`,
        name: 'WP168 QA Facility',
        active: true,
        createdAt: now,
        updatedAt: now,
      }),
    );

    const payer = await manager.getRepository(Payer).save(
      manager.getRepository(Payer).create({
        id: randomUUID(),
        payerCode: opts.payerCode,
        name: `Mock WP168 ${opts.runId}`,
        type: 'INSURER',
        active: true,
        createdAt: now,
        updatedAt: now,
      }),
    );

    const patient = manager.getRepository(Patient).create({
      id: randomUUID(),
      tenantId: tenant.id,
      mrn: `WP168-MRN-${opts.runId}`,
      dateOfBirth: '1990-01-01',
      gender: 'Male',
      fhirPatientId: null,
      source: 'TEST',
      createdBy: 'wp168',
      updatedBy: 'wp168',
      createdAt: now,
      updatedAt: now,
    });
    patient.emiratesId = `784-1990-${opts.runId.replace(/[^0-9a-f]/gi, '0').padEnd(7, '0').slice(0, 7)}-1`;
    patient.fullName = `WP168 Patient ${opts.runId}`;
    const savedPatient = await manager.getRepository(Patient).save(patient);

    const coverage = manager.getRepository(Coverage).create({
      id: randomUUID(),
      tenantId: tenant.id,
      patientId: savedPatient.id,
      patient: savedPatient,
      payerId: payer.id,
      payer,
      planName: 'MEDEXA-QA-SCENARIO-ELIGIBLE',
      networkStatus: NetworkStatus.IN_NETWORK,
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31',
      deductibleAed: '1000.00',
      deductibleRemainingAed: '400.00',
      referralRequired: false,
      status: 'ACTIVE',
      fhirCoverageId: null,
      createdBy: 'wp168',
      updatedBy: 'wp168',
      createdAt: now,
      updatedAt: now,
    });
    coverage.memberId = `WP168-MEM-${opts.runId}`;
    coverage.policyNumber = null;
    const savedCoverage = await manager.getRepository(Coverage).save(coverage);

    const registeredOn = new Date().toISOString().slice(0, 10);
    const visitOrtho = await manager.getRepository(Visit).save(
      manager.getRepository(Visit).create({
        id: randomUUID(),
        tenantId: tenant.id,
        patientId: savedPatient.id,
        patient: savedPatient,
        coverageId: savedCoverage.id,
        coverage: savedCoverage,
        facilityId: facility.code,
        department: 'Orthopaedics',
        departmentKey: 'orthopaedics',
        visitType: VisitType.SCHEDULED,
        requestedCptCode: '99213',
        serviceDescription: 'Established patient outpatient visit',
        benefitCategory: 'Evaluation and Management',
        serviceContextSource: 'MANUAL',
        registeredOn,
        checkedInAt: now,
        checkedInBy: user.id,
        eligibilityState: EligibilityOutcome.PENDING,
        eligibilityReference: null,
        bypassReason: null,
        bypassReconciledAt: null,
        closedAt: null,
        createdBy: user.id,
        updatedBy: user.id,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const visitPhysio = await manager.getRepository(Visit).save(
      manager.getRepository(Visit).create({
        id: randomUUID(),
        tenantId: tenant.id,
        patientId: savedPatient.id,
        patient: savedPatient,
        coverageId: savedCoverage.id,
        coverage: savedCoverage,
        facilityId: facility.code,
        department: 'Physiotherapy',
        departmentKey: 'physiotherapy',
        visitType: VisitType.SCHEDULED,
        requestedCptCode: '97110',
        serviceDescription: 'Therapeutic exercises',
        benefitCategory: 'Medicine',
        serviceContextSource: 'MANUAL',
        registeredOn,
        checkedInAt: now,
        checkedInBy: user.id,
        eligibilityState: EligibilityOutcome.PENDING,
        eligibilityReference: null,
        bypassReason: null,
        bypassReconciledAt: null,
        closedAt: null,
        createdBy: user.id,
        updatedBy: user.id,
        createdAt: now,
        updatedAt: now,
      }),
    );

    return {
      tenantId: tenant.id,
      payerId: payer.id,
      userId: user.id,
      patientId: savedPatient.id,
      coverageId: savedCoverage.id,
      facilityId: facility.id,
      visitOrthoId: visitOrtho.id,
      visitPhysioId: visitPhysio.id,
      checkOrthoId: '',
      checkPhysioId: '',
    };
  });
}

async function cleanupOwnedRows(
  dataSource: DataSource,
  owned: { tenantId: string },
  payerCode: string,
  cognitoSub: string,
): Promise<void> {
  if (!owned.tenantId) return;
  const tenantId = owned.tenantId;
  const checks = await dataSource.getRepository(EligibilityCheck).find({ where: { tenantId } });
  const checkIds = checks.map((row) => row.id);
  if (checkIds.length) {
    await dataSource.getRepository(EligibilityReview).delete({ tenantId });
    await dataSource.getRepository(EligibilityBypass).delete({ tenantId });
    await dataSource.getRepository(EligibilityRoutingIntent).delete({ tenantId });
    await dataSource.getRepository(EligibilityCandidate).delete({ tenantId, eligibilityCheckId: In(checkIds) });
    await dataSource.getRepository(EligibilityBenefit).delete({ tenantId, eligibilityCheckId: In(checkIds) });
    await dataSource.getRepository(EligibilityCheckItem).delete({ tenantId, eligibilityCheckId: In(checkIds) });
    await dataSource.getRepository(EligibilityCheck).delete({ tenantId });
  } else {
    await dataSource.getRepository(EligibilityReview).delete({ tenantId });
    await dataSource.getRepository(EligibilityBypass).delete({ tenantId });
    await dataSource.getRepository(EligibilityRoutingIntent).delete({ tenantId });
  }
  await dataSource.getRepository(Visit).delete({ tenantId });
  await dataSource.getRepository(Coverage).delete({ tenantId });
  await dataSource.getRepository(Patient).delete({ tenantId });
  await dataSource.getRepository(Facility).delete({ tenantId });
  await dataSource.getRepository(User).delete({ cognitoSub });
  await dataSource.query(`DELETE FROM app_user WHERE cognito_sub = $1`, [cognitoSub]).catch(() => undefined);
  await dataSource.getRepository(Tenant).delete({ id: tenantId });
  await dataSource.query(`DELETE FROM tenant WHERE id = $1::uuid`, [tenantId]).catch(() => undefined);
  await dataSource.getRepository(Payer).delete({ payerCode });
}

async function countOwnedRows(
  dataSource: DataSource,
  tenantId: string,
  payerCode: string,
  cognitoSub: string,
) {
  if (!tenantId) {
    return { visits: 0, checks: 0, patients: 0, coverages: 0, facilities: 0, users: 0, tenants: 0, payers: 0 };
  }
  const [visits, checks, patients, coverages, facilities, users, tenants, payers] = await Promise.all([
    dataSource.getRepository(Visit).count({ where: { tenantId } }),
    dataSource.getRepository(EligibilityCheck).count({ where: { tenantId } }),
    dataSource.getRepository(Patient).count({ where: { tenantId } }),
    dataSource.getRepository(Coverage).count({ where: { tenantId } }),
    dataSource.getRepository(Facility).count({ where: { tenantId } }),
    dataSource.getRepository(User).count({ where: { cognitoSub } }),
    dataSource.getRepository(Tenant).count({ where: { id: tenantId } }),
    dataSource.getRepository(Payer).count({ where: { payerCode } }),
  ]);
  return { visits, checks, patients, coverages, facilities, users, tenants, payers };
}
