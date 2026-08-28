import 'dotenv/config';
import { PrismaService } from '../src/infrastructure/database/prisma.service';

const QA_CLINICIAN_SUBS = [
  'eligibility-qa-reviewer',
  'qa-synthetic-eligibility-reviewer-v1',
] as const;

function assertLocalQaExecution(): void {
  const environment = process.env.NODE_ENV?.toLowerCase();
  if (!environment || environment === 'production') {
    throw new Error('WP-26/WP-27 QA seeding requires an explicit non-production NODE_ENV.');
  }
  if (process.env.WP26_WP27_LOCAL_QA_MODE !== 'true') {
    throw new Error('WP26_WP27_LOCAL_QA_MODE=true is required for local QA seeding.');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required.');
  }
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error('Refusing to seed a non-local PostgreSQL host.');
  }
}

async function main(): Promise<void> {
  assertLocalQaExecution();
  const db = new PrismaService();
  await db.$connect();

  try {
    const before = await referenceCounts(db);
    let clinician = await db.appUser.findFirst({
      where: {
        cognitoSub: { in: [...QA_CLINICIAN_SUBS] },
        deletedAt: null,
        tenant: { slug: { contains: 'qa', mode: 'insensitive' } },
      },
      include: { tenant: true },
      orderBy: { cognitoSub: 'asc' },
    });

    if (!clinician) {
      const tenant = await db.tenant.upsert({
        where: { slug: 'eligibility-qa' },
        create: { name: 'Eligibility QA', slug: 'eligibility-qa', status: 'ACTIVE' },
        update: {},
      });
      clinician = await db.appUser.upsert({
        where: { cognitoSub: 'eligibility-qa-reviewer' },
        create: {
          tenantId: tenant.id,
          cognitoSub: 'eligibility-qa-reviewer',
          email: 'eligibility.qa@medexa.local',
          displayName: 'Eligibility Reviewer',
          status: 'ACTIVE',
          createdBy: 'wp26-wp27-local-qa',
          updatedBy: 'wp26-wp27-local-qa',
        },
        update: {},
        include: { tenant: true },
      });
    } else if (clinician.status !== 'ACTIVE') {
      clinician = await db.appUser.update({
        where: { id: clinician.id },
        data: { status: 'ACTIVE', updatedBy: 'wp26-wp27-local-qa' },
        include: { tenant: true },
      });
    }

    await db.facility.upsert({
      where: {
        uniq_facility_tenant_code: {
          tenantId: clinician.tenantId,
          code: 'QA-FACILITY',
        },
      },
      create: {
        tenantId: clinician.tenantId,
        code: 'QA-FACILITY',
        name: 'Medexa QA Facility',
        active: true,
      },
      update: {},
    });
    await db.payer.upsert({
      where: { payerCode: 'MOCK-QA' },
      create: { payerCode: 'MOCK-QA', name: 'Mock QA Payer', active: true },
      update: {},
    });
    await db.dictIcd10cm.upsert({
      where: { code: 'I10' },
      create: { code: 'I10', description: 'Essential hypertension', active: true },
      update: {},
    });
    await db.dictCpt.upsert({
      where: { code: '99213' },
      create: { code: '99213', description: 'Office visit', active: true },
      update: {},
    });
    await db.denialCode.upsert({
      where: { code: 'CO-151' },
      create: { code: 'CO-151', description: 'CO-151', family: 'CODE' },
      update: {},
    });

    const after = await referenceCounts(db);
    const missing: string[] = [];
    if (after.ddc === 0) missing.push('DDC');
    if (after.irDrg === 0) missing.push('IR_DRG');

    process.stdout.write(`${JSON.stringify({
      safety: { hostCategory: 'LOCAL', production: false },
      qaTenant: clinician.tenant.slug,
      qaClinician: clinician.cognitoSub,
      before,
      after,
      referenceDataStatus: missing.length ? 'REFERENCE_DATA_MISSING' : 'READY',
      missingAuthoritativeSources: missing,
    }, null, 2)}\n`);
  } finally {
    await db.onModuleDestroy();
  }
}

async function referenceCounts(db: PrismaService): Promise<Record<string, number>> {
  const [icd, cpt, ddc, irDrg, denial, payer, facility, clinician] = await Promise.all([
    db.dictIcd10cm.count({ where: { code: 'I10' } }),
    db.dictCpt.count({ where: { code: '99213' } }),
    db.dictDdc.count(),
    db.dictIrdrg.count(),
    db.denialCode.count({ where: { code: 'CO-151' } }),
    db.payer.count({ where: { payerCode: 'MOCK-QA' } }),
    db.facility.count({ where: { code: 'QA-FACILITY', tenant: { slug: { contains: 'qa', mode: 'insensitive' } } } }),
    db.appUser.count({ where: { cognitoSub: { in: [...QA_CLINICIAN_SUBS] }, deletedAt: null } }),
  ]);
  return { icd, cpt, ddc, irDrg, denial, payer, facility, clinician };
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
