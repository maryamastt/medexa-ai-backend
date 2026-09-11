import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { readLiveAuroraCatalogSnapshot } from '../src/commands/live-aurora-catalog';
import {
  classifyLiveAuroraDrift,
  compileLiveAuroraRepairStatements,
  verifyLiveAuroraAuthoritativeSources,
} from '../src/commands/live-aurora-drift';

const targetObjects = new Set([
  'appeal.appeal_draft',
  'provenance.model_invocation_id',
  'service_order.measured_minutes',
]);

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

  try {
    const authority = await verifyLiveAuroraAuthoritativeSources();
    const schema = classifyLiveAuroraDrift(
      await readLiveAuroraCatalogSnapshot(prisma),
      authority.canonicalMeasuredMinutesExpression,
    );
    const repairs = schema.objects.filter((object) =>
      targetObjects.has(object.object) &&
      (object.classification === 'MISSING_SAFE_ADDITIVE' || object.classification === 'MISMATCHED_SAFE_REPAIR'));
    const statements = compileLiveAuroraRepairStatements(repairs);

    console.log(`RCM seed drift repair: ${apply ? 'APPLY' : 'DRY RUN'}`);
    console.log(`Repairs: ${repairs.map((repair) => repair.object).join(', ') || 'none'}`);
    console.log(`Statements: ${statements.length}`);
    if (!apply || statements.length === 0) return;

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL search_path = public');
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
    }, { timeout: 60000 });

    const after = classifyLiveAuroraDrift(
      await readLiveAuroraCatalogSnapshot(prisma),
      authority.canonicalMeasuredMinutesExpression,
    );
    const unresolved = after.objects.filter((object) =>
      targetObjects.has(object.object) && object.classification !== 'PRESENT_COMPLIANT');
    if (unresolved.length > 0) {
      throw new Error(`Repairs still unresolved: ${unresolved.map((object) => `${object.object}:${object.classification}`).join(', ')}`);
    }
    console.log('RCM seed drift repairs verified.');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
