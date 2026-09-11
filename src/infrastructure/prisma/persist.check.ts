/**
 * Runnable check: Prisma tenancy GUC + tokenization.
 * Skip DB when DATABASE_URL is unset.
 *
 *   npm run check:persist
 */
import 'dotenv/config';
import { equal, ok } from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { DEV_TENANT_UUID, isUuid } from '../../common/tenancy/tenant-context';
import { TokenizationService } from '../deidentification/tokenization.service';

async function main() {
  const tok = new TokenizationService();
  const t = tok.tokenize(
    'Patient Amina Al Mansoori EID 784-1990-1234567-1 member_id=MEM-9988',
  );
  ok(!t.tokenizedText.includes('784-1990-1234567-1'), 'EID must be tokenized');
  ok(!t.tokenizedText.includes('Amina Al Mansoori'), 'name must be tokenized');
  ok(!t.tokenizedText.includes('MEM-9988'), 'member id must be tokenized');
  equal(
    tok.reidentify(t.tokenizedText, t.tokenMap).includes('784-1990-1234567-1'),
    true,
  );

  const url = process.env.DATABASE_URL;
  if (!url) {
    // eslint-disable-next-line no-console
    console.log('persist.check: skip Prisma (DATABASE_URL unset); tokenization ok');
    return;
  }

  ok(isUuid(DEV_TENANT_UUID));
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 8000 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    await prisma.$connect();
    const ping = await prisma.$queryRaw<Array<{ one: number }>>`SELECT 1 as one`;
    equal(Number(Object.values(ping[0])[0]), 1);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${DEV_TENANT_UUID}, true)`;
      const guc = await tx.$queryRaw<Array<{ v: string | null }>>`
        SELECT current_setting('app.tenant_id', true) as v
      `;
      equal(guc[0]?.v, DEV_TENANT_UUID);

      await tx.tenant.upsert({
        where: { id: DEV_TENANT_UUID },
        create: {
          id: DEV_TENANT_UUID,
          name: 'Dev Tenant',
          slug: `tenant-${DEV_TENANT_UUID.slice(0, 8)}`,
          status: 'ACTIVE',
          region: 'me-central-1',
          settings: {},
        },
        update: {},
      });
    });

    // eslint-disable-next-line no-console
    console.log('persist.check: Prisma SELECT 1 + SET LOCAL app.tenant_id ok');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
