import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { LEGAL_NOTE_KIND } from '../clinical-documentation/consultation-note.constants';
import { ServiceOrdersService } from './service-orders.service';
import { TimeBasedCptService } from './services/time-based-cpt.service';
import { TimeBasedUnitsService } from './services/time-based-units.service';
import {
  ServiceOrderAuthRequirement,
  SEED_TIME_BASED_CPT_CODES,
  ServiceOrderReleaseState,
} from './service-orders.constants';
import type { AuthenticatedAccount } from '../accounts/accounts.service';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL;
const requested = process.env.RUN_WP172_POSTGRES === 'true';
const safeLocalDatabase =
  requested
  && Boolean(databaseUrl)
  && process.env.RUN_DB_TESTS !== '0'
  && (() => {
    try {
      const host = new URL(databaseUrl!).hostname;
      return ['localhost', '127.0.0.1', '::1'].includes(host);
    } catch {
      return false;
    }
  })();

const describePostgres = safeLocalDatabase ? describe : describe.skip;

/** Honest RUN vs SKIPPED accounting for the final DOD report (not silent no-op passes). */
export const wp172PostgresAssertionReport = {
  run: [] as string[],
  skipped: [] as string[],
};

function createTestPrisma(connectionString: string): { prisma: PrismaClient; pool: Pool } {
  const pool = new Pool({ connectionString });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return { prisma, pool };
}

async function wp172MigrationReady(prisma: PrismaClient): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'dict_cpt'
        AND column_name = 'is_time_based'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'service_order'
        AND a.attname = 'measured_minutes'
        AND a.attgenerated <> ''
    ) AS ok
  `;
  return Boolean(rows[0]?.ok);
}

async function wp172PrismaFixtureReady(prisma: PrismaClient): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typname = 'EligibilityOutcome'
    ) AS ok
  `;
  return Boolean(rows[0]?.ok);
}

async function bootstrapSqlOrderFixture(
  prisma: PrismaClient,
  suffix: string,
): Promise<MinimalOrderRow | null> {
  const tenant = await prisma.tenant.create({
    data: {
      name: `wp172-sql-${suffix}`,
      slug: `wp172-sql-${suffix}`,
      facilityLicense: 'DHA-F-WP172-SQL',
    },
  });
  await prisma.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, false)`;
  const user = await prisma.appUser.create({
    data: {
      tenantId: tenant.id,
      cognitoSub: `wp172-sql-${suffix}`,
      email: `wp172-sql-${suffix}@example.test`,
      displayName: 'WP172 SQL Clinician',
    },
  });
  const patient = await prisma.patient.create({
    data: {
      tenantId: tenant.id,
      mrn: `MRN-WP172-SQL-${suffix}`,
      emiratesId: '784-1990-4444444-4',
      fullName: 'WP172 SQL Patient',
      emiratesIdEnc: Buffer.from('784-1990-4444444-4'),
      emiratesIdHash: `eid-wp172-sql-${suffix}`,
      fullNameEnc: Buffer.from('WP172 SQL Patient'),
    },
  });

  const visitId = randomUUID();
  const encounterId = randomUUID();
  const noteId = randomUUID();
  const eligibilityColumn = await prisma.$queryRaw<Array<{ udt_name: string }>>`
    SELECT udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'visit'
      AND column_name = 'eligibility_state'
  `;
  const eligibilitySql = eligibilityColumn.length === 0 ? '' : ', eligibility_state';
  const eligibilityValue =
    eligibilityColumn.length === 0
      ? ''
      : eligibilityColumn[0]?.udt_name === 'EligibilityOutcome'
        ? ", 'Pending'::\"EligibilityOutcome\""
        : ", 'Pending'";

  await prisma.$executeRawUnsafe(`
    INSERT INTO visit (
      id, tenant_id, patient_id, facility_id, department, department_key, visit_type,
      registered_on, requested_cpt_code, service_description, benefit_category, service_context_source,
      checked_in_at, checked_in_by, created_by, updated_by, created_at, updated_at${eligibilitySql}
    ) VALUES (
      '${visitId}', '${tenant.id}', '${patient.id}', 'DHA-F-WP172-SQL', 'OPD', 'OPD', 'OUTPATIENT',
      CURRENT_DATE, '', '', '', 'MANUAL',
      NOW(), '${user.id}', 'wp172-sql', 'wp172-sql', NOW(), NOW()${eligibilityValue}
    )
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO encounter (
      id, tenant_id, patient_id, visit_id, facility_id, clinician_id, encounter_type,
      start_at, created_by, updated_by, created_at, updated_at
    ) VALUES (
      '${encounterId}', '${tenant.id}', '${patient.id}', '${visitId}', 'DHA-F-WP172-SQL', 'DHA-P-1234567', 'Outpatient',
      NOW(), 'wp172-sql', 'wp172-sql', NOW(), NOW()
    )
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO consultation_note (
      id, tenant_id, visit_id, encounter_id, note_kind, status, created_by, updated_by, created_at, updated_at
    ) VALUES (
      '${noteId}', '${tenant.id}', '${visitId}', '${encounterId}', '${LEGAL_NOTE_KIND}', 'DRAFT', '${user.id}', '${user.id}', NOW(), NOW()
    )
  `);

  return {
    id: randomUUID(),
    tenantId: tenant.id,
    visitId,
    encounterId,
    noteId,
    orderedById: user.id,
  };
}

async function databaseReachable(): Promise<boolean> {
  if (!databaseUrl || process.env.RUN_DB_TESTS === '0' || !requested) return false;
  const { prisma, pool } = createTestPrisma(databaseUrl);
  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    return await wp172MigrationReady(prisma);
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

type MinimalOrderRow = {
  id: string;
  tenantId: string;
  visitId: string;
  encounterId: string;
  noteId: string;
  orderedById: string;
};

describePostgres('WP-172 service orders (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  let prisma!: PrismaClient;
  let pool!: Pool;
  let service!: ServiceOrdersService;

  let migrationReady = false;
  let fixtureReady = false;
  let sqlFixtureOnly = false;
  let tenantId = '';
  let clinicianId = '';
  let noteId = '';
  let actor!: AuthenticatedAccount;
  let minimalOrder!: MinimalOrderRow;

  function fixture() {
    if (!fixtureReady || !tenantId || !noteId) return null;
    return { tenantId, noteId, clinicianId, actor, minimalOrder };
  }

  function skipWorkflow(name: string): boolean {
    if (!fixtureReady || sqlFixtureOnly) {
      wp172PostgresAssertionReport.skipped.push(name);
      console.warn(
        `[wp172][SKIPPED] ${name} — ${sqlFixtureOnly ? 'SQL-only fixture (Prisma service workflow unavailable)' : 'full Nest Postgres fixture unavailable'}`,
      );
      return true;
    }
    return false;
  }

  async function insertBareServiceOrder(overrides: {
    isTimeBased?: boolean;
    code?: string;
    startedAt?: Date | null;
    endedAt?: Date | null;
    performedAt?: Date | null;
    authRequirement?: string;
    releaseState?: string;
    authorizationNumber?: string | null;
  } = {}): Promise<string> {
    const id = randomUUID();
    const code = overrides.code ?? '97110';
    const startedAt = overrides.startedAt ?? null;
    const endedAt = overrides.endedAt ?? null;
    const performedAt = overrides.performedAt ?? null;
    await prisma.$executeRaw`
      INSERT INTO service_order (
        id, tenant_id, visit_id, encounter_id, note_id, code, description,
        ordered_by, ordered_at, auth_requirement, release_state, authorization_number,
        is_time_based, started_at, ended_at, performed_at, created_by, updated_by, created_at, updated_at
      ) VALUES (
        ${id}::uuid,
        ${minimalOrder.tenantId}::uuid,
        ${minimalOrder.visitId}::uuid,
        ${minimalOrder.encounterId}::uuid,
        ${minimalOrder.noteId}::uuid,
        ${code},
        'WP-172 postgres fixture order',
        ${minimalOrder.orderedById}::uuid,
        NOW(),
        ${overrides.authRequirement ?? ServiceOrderAuthRequirement.UnableToDetermine},
        ${overrides.releaseState ?? ServiceOrderReleaseState.Blocked},
        ${overrides.authorizationNumber ?? null},
        ${overrides.isTimeBased ?? true},
        ${startedAt},
        ${endedAt},
        ${performedAt},
        'wp172-postgres',
        'wp172-postgres',
        NOW(),
        NOW()
      )
    `;
    return id;
  }

  async function readMeasuredMinutes(orderId: string): Promise<number | null> {
    const rows = await prisma.$queryRaw<Array<{ measured_minutes: number | null }>>`
      SELECT measured_minutes FROM service_order WHERE id = ${orderId}::uuid
    `;
    return rows[0]?.measured_minutes ?? null;
  }

  async function deleteServiceOrder(orderId: string): Promise<void> {
    await prisma.$executeRaw`DELETE FROM service_order WHERE id = ${orderId}::uuid`;
  }

  beforeAll(async () => {
    migrationReady = await databaseReachable();
    if (!migrationReady) {
      console.warn(
        '[wp172] DATABASE_URL unreachable, RUN_WP172_POSTGRES not set, or WP-172 migration not applied — skipping Postgres suite',
      );
      return;
    }

    ({ prisma, pool } = createTestPrisma(databaseUrl!));
    service = new ServiceOrdersService(
      prisma as never,
      new TimeBasedCptService(),
      new TimeBasedUnitsService(),
    );

    await prisma.$connect();
    const prismaFixtureReady = await wp172PrismaFixtureReady(prisma);
    if (prismaFixtureReady) {
      try {
        const tenant = await prisma.tenant.create({
          data: {
            name: `wp172-${suffix}`,
            slug: `wp172-${suffix}`,
            facilityLicense: 'DHA-F-WP172',
          },
        });
        tenantId = tenant.id;

        const user = await prisma.appUser.create({
          data: {
            tenantId,
            cognitoSub: `wp172-${suffix}`,
            email: `wp172-${suffix}@example.test`,
            displayName: 'WP172 Clinician',
          },
        });
        clinicianId = user.id;
        actor = {
          id: clinicianId,
          email: user.email,
          firstName: 'WP172',
          lastName: 'Clinician',
          tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
          role: { name: 'CLINICIAN' },
          permissions: ['*'],
        };

        const patient = await prisma.patient.create({
          data: {
            tenantId,
            mrn: `MRN-WP172-${suffix}`,
            emiratesId: '784-1990-3333333-3',
            fullName: 'WP172 Patient',
            emiratesIdEnc: Buffer.from('784-1990-3333333-3'),
            emiratesIdHash: `eid-wp172-${suffix}`,
            fullNameEnc: Buffer.from('WP172 Patient'),
          },
        });

        const visit = await prisma.visit.create({
          data: {
            tenantId,
            patientId: patient.id,
            facilityId: 'DHA-F-WP172',
            department: 'OPD',
            visitType: 'OUTPATIENT',
            checkedInAt: new Date(),
            checkedInById: clinicianId,
          },
        });

        const encounter = await prisma.encounter.create({
          data: {
            tenantId,
            patientId: patient.id,
            visitId: visit.id,
            startAt: new Date(),
            createdBy: `wp172-${suffix}`,
          },
        });

        const note = await prisma.consultationNote.create({
          data: {
            tenantId,
            visitId: visit.id,
            encounterId: encounter.id,
            noteKind: LEGAL_NOTE_KIND,
            status: 'DRAFT',
            createdBy: clinicianId,
            updatedBy: clinicianId,
          },
        });
        noteId = note.id;
        minimalOrder = {
          id: randomUUID(),
          tenantId,
          visitId: visit.id,
          encounterId: encounter.id,
          noteId: note.id,
          orderedById: clinicianId,
        };
        fixtureReady = true;
      } catch (error) {
        fixtureReady = false;
        console.warn('[wp172] Prisma fixture setup failed — trying SQL-only fixture', error);
      }
    }

    if (!fixtureReady) {
      try {
        minimalOrder = (await bootstrapSqlOrderFixture(prisma, suffix))!;
        tenantId = minimalOrder.tenantId;
        clinicianId = minimalOrder.orderedById;
        noteId = minimalOrder.noteId;
        const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
        const user = await prisma.appUser.findUniqueOrThrow({ where: { id: clinicianId } });
        actor = {
          id: clinicianId,
          email: user.email,
          firstName: 'WP172',
          lastName: 'SQL',
          tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
          role: { name: 'CLINICIAN' },
          permissions: ['*'],
        };
        fixtureReady = true;
        sqlFixtureOnly = true;
      } catch (error) {
        fixtureReady = false;
        console.warn(
          '[wp172] SQL-only fixture unavailable — DB constraint/workflow assertions will be SKIPPED',
          error,
        );
      }
    }

    if (fixtureReady) {
      await prisma.$executeRaw`
        INSERT INTO dict_cpt (code, description, active, is_time_based, time_minimum_minutes, time_unit_minutes)
        VALUES ('99213', 'Office visit, established patient', true, false, NULL, NULL)
        ON CONFLICT (code) DO UPDATE SET active = true, is_time_based = false
      `;
    }
  });

  afterAll(async () => {
    if (!fixtureReady || !tenantId) {
      await pool?.end().catch(() => undefined);
      return;
    }
    try {
      await prisma.serviceOrder.deleteMany({ where: { tenantId } });
      await prisma.consultationNote.deleteMany({ where: { tenantId } });
      await prisma.encounter.deleteMany({ where: { tenantId } });
      await prisma.visit.deleteMany({ where: { tenantId } });
      await prisma.patient.deleteMany({ where: { tenantId } });
      await prisma.appUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { id: tenantId } });
    } finally {
      await prisma.$disconnect().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }
  });

  it('persists dict_cpt.is_time_based and canonical metadata for known CPTs', async () => {
    expect(migrationReady).toBe(true);
    wp172PostgresAssertionReport.run.push('dict_cpt.is_time_based metadata');
    for (const code of SEED_TIME_BASED_CPT_CODES) {
      const row = await prisma.dictCpt.findUnique({ where: { code } });
      expect(row?.isTimeBased).toBe(true);
      expect(row?.timeMinimumMinutes).toBe(13);
      expect(row?.timeUnitMinutes).toBe(15);
    }
  });

  it('generates measured_minutes from PostgreSQL for a 30-minute span', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('generated measured_minutes (30 min)');
      console.warn('[wp172][SKIPPED] generated measured_minutes — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('generated measured_minutes (30 min)');
    const orderId = await insertBareServiceOrder({
      startedAt: new Date('2026-01-01T10:00:00.000Z'),
      endedAt: new Date('2026-01-01T10:30:00.000Z'),
      performedAt: new Date('2026-01-01T10:30:00.000Z'),
    });
    const measuredMinutes = await readMeasuredMinutes(orderId);
    expect(measuredMinutes).toBe(30);
    await deleteServiceOrder(orderId);
  });

  it('floors measured_minutes from partial-minute spans', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('floored measured_minutes');
      console.warn('[wp172][SKIPPED] floored measured_minutes — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('floored measured_minutes');
    const orderId = await insertBareServiceOrder({
      startedAt: new Date('2026-01-01T10:00:00.000Z'),
      endedAt: new Date('2026-01-01T10:29:59.000Z'),
      performedAt: new Date('2026-01-01T10:29:59.000Z'),
    });
    const measuredMinutes = await readMeasuredMinutes(orderId);
    expect(measuredMinutes).toBe(29);
    await deleteServiceOrder(orderId);
  });

  it('rejects manual measured_minutes override at the database', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('manual measured_minutes override rejected');
      console.warn('[wp172][SKIPPED] manual measured_minutes override — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('manual measured_minutes override rejected');
    const orderId = await insertBareServiceOrder();
    await expect(
      prisma.$executeRaw`
        UPDATE service_order
        SET measured_minutes = 99
        WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await deleteServiceOrder(orderId);
  });

  it('rejects invalid negative span at the database', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('negative span rejected');
      console.warn('[wp172][SKIPPED] negative span — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('negative span rejected');
    const orderId = await insertBareServiceOrder();
    await expect(
      prisma.$executeRaw`
        UPDATE service_order
        SET
          started_at = ${new Date('2026-01-01T11:00:00.000Z')},
          ended_at = ${new Date('2026-01-01T10:00:00.000Z')}
        WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await deleteServiceOrder(orderId);
  });

  it('rejects performed time-based order without measured span via CHECK constraint', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('time-based performed span required');
      console.warn('[wp172][SKIPPED] time-based performed span — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('time-based performed span required');
    const orderId = await insertBareServiceOrder({ startedAt: null, endedAt: null, performedAt: null });
    await expect(
      prisma.$executeRaw`
        UPDATE service_order
        SET performed_at = NOW()
        WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await deleteServiceOrder(orderId);
  });

  it('rejects Released Required order without authorization number', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('release requires auth number');
      console.warn('[wp172][SKIPPED] release requires auth — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('release requires auth number');
    const orderId = await insertBareServiceOrder({
      code: '99213',
      isTimeBased: false,
    });
    await expect(
      prisma.$executeRaw`
        UPDATE service_order
        SET
          auth_requirement = ${ServiceOrderAuthRequirement.Required},
          release_state = ${ServiceOrderReleaseState.Released},
          authorization_number = NULL
        WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await deleteServiceOrder(orderId);
  });

  it('accepts Released Required order with authorization number', async () => {
    expect(migrationReady).toBe(true);
    if (!fixtureReady) {
      wp172PostgresAssertionReport.skipped.push('authorized release accepted');
      console.warn('[wp172][SKIPPED] authorized release — fixture unavailable');
      return;
    }
    wp172PostgresAssertionReport.run.push('authorized release accepted');
    const orderId = await insertBareServiceOrder({
      code: '99213',
      isTimeBased: false,
    });
    await prisma.$executeRaw`
      UPDATE service_order
      SET
        auth_requirement = ${ServiceOrderAuthRequirement.Required},
        release_state = ${ServiceOrderReleaseState.Released},
        authorization_number = 'AUTH-12345'
      WHERE id = ${orderId}::uuid
    `;
    const rows = await prisma.$queryRaw<Array<{ release_state: string; authorization_number: string | null }>>`
      SELECT release_state, authorization_number
      FROM service_order
      WHERE id = ${orderId}::uuid
    `;
    expect(rows[0]?.release_state).toBe(ServiceOrderReleaseState.Released);
    expect(rows[0]?.authorization_number).toBe('AUTH-12345');
    await deleteServiceOrder(orderId);
  });

  async function allowSqlPerformance(orderId: string): Promise<void> {
    await prisma.$executeRaw`
      UPDATE service_order
      SET auth_requirement = ${ServiceOrderAuthRequirement.NotRequired},
          release_state = ${ServiceOrderReleaseState.Released}
      WHERE id = ${orderId}::uuid
    `;
  }

  it('produces units null below minimum through service workflow', async () => {
    expect(migrationReady).toBe(true);
    const name = 'below-minimum units null workflow';
    if (skipWorkflow(name)) return;
    wp172PostgresAssertionReport.run.push(name);
    const ctx = fixture()!;
    const created = await service.createForNote(ctx.tenantId, ctx.noteId, ctx.actor, { code: '97110' });
    await allowSqlPerformance(created.id);
    await prisma.serviceOrder.update({
      where: { id: created.id },
      data: { startedAt: new Date('2026-01-01T10:00:00.000Z') },
    });
    const completed = await service.completeOrder(ctx.tenantId, created.id, ctx.actor, {
      endedAt: '2026-01-01T10:10:00.000Z',
    });
    expect(completed.measuredMinutes).toBe(10);
    expect(completed.units).toBeNull();
    expect(completed.belowMinimumBillable).toBe(true);
  });

  it('derives units from DB measured_minutes through service workflow', async () => {
    expect(migrationReady).toBe(true);
    const name = 'units from DB measured_minutes workflow';
    if (skipWorkflow(name)) return;
    wp172PostgresAssertionReport.run.push(name);
    const ctx = fixture()!;
    const created = await service.createForNote(ctx.tenantId, ctx.noteId, ctx.actor, { code: '97110' });
    await allowSqlPerformance(created.id);
    await service.startOrder(ctx.tenantId, created.id, ctx.actor);
    await prisma.serviceOrder.update({
      where: { id: created.id },
      data: { startedAt: new Date('2026-01-01T10:00:00.000Z') },
    });
    const completed = await service.completeOrder(ctx.tenantId, created.id, ctx.actor, {
      endedAt: '2026-01-01T10:30:00.000Z',
    });
    expect(completed.measuredMinutes).toBe(30);
    expect(completed.units).toBe(2);
  });
});

describePostgres('WP-174 patient notification (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let prisma!: PrismaClient;
  let pool!: Pool;

  let migrationReady = false;
  let fixtureReady = false;
  let minimalOrder!: MinimalOrderRow;

  beforeAll(async () => {
    migrationReady = await databaseReachable();
    if (!migrationReady) return;
    ({ prisma, pool } = createTestPrisma(databaseUrl!));
    await prisma.$connect();
    const wp174Ready = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_service_order_patient_notification_consistency'
      ) AS ok
    `;
    migrationReady = Boolean(wp174Ready[0]?.ok);
    if (!migrationReady) return;

    await prisma.$executeRaw`
      INSERT INTO dict_cpt (code, description, active)
      VALUES ('99213', 'Office visit, established patient', true)
      ON CONFLICT (code) DO NOTHING
    `;

    try {
      minimalOrder = (await bootstrapSqlOrderFixture(prisma, `wp174-${Date.now()}`))!;
      fixtureReady = true;
    } catch (error) {
      fixtureReady = false;
      console.warn('[wp174] SQL fixture setup failed', error);
    }
  });

  afterAll(async () => {
    if (fixtureReady && minimalOrder?.tenantId) {
      await prisma.$executeRaw`DELETE FROM service_order WHERE tenant_id = ${minimalOrder.tenantId}::uuid`;
      await prisma.consultationNote.deleteMany({ where: { tenantId: minimalOrder.tenantId } });
      await prisma.encounter.deleteMany({ where: { tenantId: minimalOrder.tenantId } });
      await prisma.visit.deleteMany({ where: { tenantId: minimalOrder.tenantId } });
      await prisma.patient.deleteMany({ where: { tenantId: minimalOrder.tenantId } });
      await prisma.appUser.deleteMany({ where: { tenantId: minimalOrder.tenantId } });
      await prisma.tenant.delete({ where: { id: minimalOrder.tenantId } });
    }
    await prisma?.$disconnect().catch(() => undefined);
    await pool?.end().catch(() => undefined);
  });

  async function insertOrder(): Promise<string> {
    const id = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO service_order (
        id, tenant_id, visit_id, encounter_id, note_id, code, description,
        ordered_by, ordered_at, auth_requirement, release_state, authorization_number,
        is_time_based, created_by, updated_by, created_at, updated_at
      ) VALUES (
        ${id}::uuid,
        ${minimalOrder.tenantId}::uuid,
        ${minimalOrder.visitId}::uuid,
        ${minimalOrder.encounterId}::uuid,
        ${minimalOrder.noteId}::uuid,
        '99213',
        'WP-174 postgres order',
        ${minimalOrder.orderedById}::uuid,
        NOW(),
        ${ServiceOrderAuthRequirement.Required},
        ${ServiceOrderReleaseState.Blocked},
        'AUTH-1',
        false,
        'wp174',
        'wp174',
        NOW(),
        NOW()
      )
    `;
    return id;
  }

  it('rejects patient_decision without patient_notified_at', async () => {
    expect(migrationReady).toBe(true);
    expect(fixtureReady).toBe(true);
    const orderId = await insertOrder();
    await expect(
      prisma.$executeRaw`
        UPDATE service_order SET patient_decision = 'Decline' WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await prisma.$executeRaw`DELETE FROM service_order WHERE id = ${orderId}::uuid`;
  });

  it('rejects performed_at before patient_notified_at', async () => {
    expect(migrationReady).toBe(true);
    expect(fixtureReady).toBe(true);
    const orderId = await insertOrder();
    await expect(
      prisma.$executeRaw`
        UPDATE service_order
        SET
          patient_notified_at = ${new Date('2026-01-01T12:00:00.000Z')},
          patient_decision = 'ProceedSelfPay',
          performed_at = ${new Date('2026-01-01T11:00:00.000Z')}
        WHERE id = ${orderId}::uuid
      `,
    ).rejects.toThrow();
    await prisma.$executeRaw`DELETE FROM service_order WHERE id = ${orderId}::uuid`;
  });
});
