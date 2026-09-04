/**
 * Explicit Eligibility QA canonical identity seed (Prisma only).
 *
 * Requires BOTH:
 *   ELIGIBILITY_QA_MODE=true
 *   ALLOW_ELIGIBILITY_QA_SEED=true
 *
 * Does NOT run on app/Docker/CDK/CI startup. Identity only — no PHI rows.
 *
 *   npm run seed:eligibility-qa-canonical
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { buildDatabaseUrl } from '../../../config/configuration';
import {
  assertEligibilityQaCanonicalSeedAllowed,
  EligibilityQaCanonicalSeedDisabledError,
  seedEligibilityQaCanonicalIdentity,
} from './eligibility-qa-canonical-identity.seeder';

async function main(): Promise<void> {
  try {
    // Gate before any DB connection / Prisma client construction.
    assertEligibilityQaCanonicalSeedAllowed(process.env);
  } catch (err) {
    if (err instanceof EligibilityQaCanonicalSeedDisabledError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const url = buildDatabaseUrl(process.env) || process.env.DATABASE_URL;
  if (!url) {
    process.stderr.write(
      'Eligibility QA canonical seed aborted: DATABASE_URL / DB_* not configured. No writes performed.\n',
    );
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 15_000,
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

  try {
    await prisma.$connect();
    const result = await seedEligibilityQaCanonicalIdentity(
      prisma as unknown as import('./eligibility-qa-canonical-identity.seeder').EligibilityQaCanonicalPrisma,
    );
    process.stdout.write(
      `Eligibility QA canonical identity seed ready: ${JSON.stringify(result)}\n`,
    );
    if (result.unexpectedRoleScopes.length > 0) {
      process.stdout.write(
        `Note: role retained unexpected extra scopes (not removed): ${JSON.stringify(result.unexpectedRoleScopes)}\n`,
      );
    }
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main().catch((err) => {
  process.stderr.write(
    `${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
