import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { classifyLiveAuroraDrift, verifyLiveAuroraAuthoritativeSources } from './live-aurora-drift';
import { readLiveAuroraCatalogSnapshot } from './live-aurora-catalog';
export { readLiveAuroraCatalogSnapshot, probeProvenanceInvocation, probeAppealDraftJson } from './live-aurora-catalog';

export function formatLiveAuroraDriftReport(
  report: ReturnType<typeof classifyLiveAuroraDrift>,
): string {
  const counts = report.objects.reduce<Record<string, number>>((result, object) => {
    result[object.classification] = (result[object.classification] ?? 0) + 1;
    return result;
  }, {});
  const lines = [
    'MODE=READ_ONLY_CATALOG_AUDIT',
    `EXPECTED_OBJECTS=${report.expectedObjectCount}`,
    `CLASSIFIED_OBJECTS=${report.classifiedObjectCount}`,
    `ALL_OBJECTS_CLASSIFIED=${report.allObjectsClassified}`,
    'WRITES_ALLOWED=false',
    `CLASSIFICATION_COUNTS=${JSON.stringify(counts)}`,
  ];
  for (const object of report.objects) {
    lines.push(`OBJECT=${JSON.stringify(object)}`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    process.stdout.write('Usage: node dist/commands/audit-live-aurora-drift.js\nRead-only authoritative schema audit. --help performs no database initialization.\n');
    return;
  }
  Logger.overrideLogger(false);
  if (process.argv.length > 2) throw new Error('This audit-only command accepts no arguments');
  const authority = await verifyLiveAuroraAuthoritativeSources();
  const prisma = new PrismaService(new ConfigService());
  try {
    if (!(await prisma.ensureConnected())) throw new Error('Database connection unavailable');
    const snapshot = await readLiveAuroraCatalogSnapshot(prisma.raw);
    const report = classifyLiveAuroraDrift(
      snapshot,
      authority.canonicalMeasuredMinutesExpression,
    );
    process.stdout.write(`${formatLiveAuroraDriftReport(report)}\n`);
    if (!report.allObjectsClassified) process.exitCode = 1;
  } finally {
    await prisma.onModuleDestroy();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    process.stderr.write(`LIVE_AURORA_AUDIT_FAILED=${errorClass}\n`);
    process.exitCode = 1;
  });
}
