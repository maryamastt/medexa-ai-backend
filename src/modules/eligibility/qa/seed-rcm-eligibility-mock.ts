/**
 * Explicit RCM Eligibility production-mock seed (Prisma).
 *
 * Requires: RCM_PRODUCTION_MOCK_SEED=true
 * Does NOT run on app/Docker/CDK startup.
 *
 *   npm run seed:rcm-eligibility-mock
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { buildDatabaseUrl } from '../../../config/configuration';
import {
  assertRcmProductionMockSeedAllowed,
  seedRcmEligibilityProductionMock,
} from './rcm-eligibility-production-mock.seed';

async function main(): Promise<void> {
  try {
    assertRcmProductionMockSeedAllowed(process.env);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const url = buildDatabaseUrl(process.env) || process.env.DATABASE_URL;
  if (!url) {
    process.stderr.write(
      'RCM Eligibility mock seed aborted: DATABASE_URL / DB_* not configured.\n',
    );
    process.exit(1);
  }

  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 15_000 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    await prisma.$connect();
    const result = await seedRcmEligibilityProductionMock(prisma);
    process.stdout.write(
      `RCM Eligibility production-mock seed ready: ${JSON.stringify(result)}\n`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
