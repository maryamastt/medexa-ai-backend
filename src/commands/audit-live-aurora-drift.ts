import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import {
  LIVE_AURORA_COLUMN_OBJECTS,
  LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT,
  classifyLiveAuroraDrift,
  verifyLiveAuroraAuthoritativeSources,
  type LiveAuroraCatalogSnapshot,
  type MeasuredMinutesSafetyProbe,
  type SemanticIndexRow,
  type TableSafetyProbe,
  type UniqueDataProbe,
} from './live-aurora-drift';
import type { SchemaColumnRow } from './live-demo-schema';

const MANAGED_MEASURED_MINUTES_DEPENDENCIES = new Set([
  'chk_service_order_time_based_performed_requires_span',
]);

function quotedIdentifier(value: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error('Unsafe catalog identifier');
  return `"${value}"`;
}

type CatalogClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function readLiveAuroraCatalogSnapshot(
  prisma: CatalogClient,
): Promise<LiveAuroraCatalogSnapshot> {
  const objects = [...LIVE_AURORA_COLUMN_OBJECTS, MEASURED_MINUTES_OBJECT];
  const tables = [...new Set(objects.map((object) => object.split('.')[0]))].sort();
  const tableRows = await prisma.$queryRaw<Array<{ table_name: string }>>(Prisma.sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name IN (${Prisma.join(tables)})
  `);
  const actualTables = tableRows.map((row) => row.table_name);
  const columns = await prisma.$queryRaw<SchemaColumnRow[]>(Prisma.sql`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default,
           character_maximum_length, datetime_precision, is_generated, generation_expression
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN (${Prisma.join(tables)})
  `);
  const indexes = await prisma.$queryRaw<SemanticIndexRow[]>(Prisma.sql`
    SELECT tbl.relname AS table_name,
           idx.relname AS index_name,
           pi.indisunique AS is_unique,
           pi.indisvalid AS is_valid,
           position('NULLS NOT DISTINCT' IN pg_get_indexdef(pi.indexrelid)) > 0
             AS nulls_not_distinct,
           COALESCE(array_agg(att.attname ORDER BY keys.ordinality)
             FILTER (WHERE keys.attnum > 0 AND keys.ordinality <= pi.indnkeyatts),
             ARRAY[]::name[])::text[] AS key_columns,
           pg_get_expr(pi.indpred, pi.indrelid) AS predicate,
           pg_get_expr(pi.indexprs, pi.indrelid) AS expressions
    FROM pg_index pi
    JOIN pg_class idx ON idx.oid = pi.indexrelid
    JOIN pg_class tbl ON tbl.oid = pi.indrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    LEFT JOIN LATERAL unnest(pi.indkey) WITH ORDINALITY AS keys(attnum, ordinality) ON true
    LEFT JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = keys.attnum
    WHERE ns.nspname = 'public'
      AND tbl.relname IN ('rule', 'rule_version')
    GROUP BY tbl.relname, idx.relname, pi.indexrelid, pi.indisunique, pi.indisvalid,
             pi.indpred, pi.indrelid, pi.indexprs
  `);

  const visibility = await prisma.$queryRaw<Array<{
    table_name: string;
    visibility_authoritative: boolean;
  }>>(Prisma.sql`
    SELECT c.relname AS table_name,
      (
        r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
        OR (pg_has_role(current_user, c.relowner, 'MEMBER') AND NOT c.relforcerowsecurity)
      ) AS visibility_authoritative
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relname IN (${Prisma.join(tables)})
  `);
  const tableSafety: TableSafetyProbe[] = [];
  for (const table of actualTables) {
    const [count] = await prisma.$queryRaw<Array<{ row_count: bigint }>>(
      Prisma.raw(`SELECT count(*)::bigint AS row_count FROM public.${quotedIdentifier(table)}`),
    );
    tableSafety.push({
      table_name: table,
      row_count: count?.row_count ?? 0n,
      visibility_authoritative:
        visibility.find((entry) => entry.table_name === table)?.visibility_authoritative === true,
    });
  }

  const uniqueData: UniqueDataProbe[] = [];
  for (const expected of LIVE_AURORA_UNIQUE_INDEXES) {
    if (!actualTables.includes(expected.table)) continue;
    const columnsSql = expected.columns.map(quotedIdentifier).join(', ');
    const nonNullSql = expected.columns
      .map((column) => `${quotedIdentifier(column)} IS NOT NULL`)
      .join(' AND ');
    const [duplicates] = await prisma.$queryRaw<Array<{ duplicate_group_count: bigint }>>(
      Prisma.raw(
        `SELECT count(*)::bigint AS duplicate_group_count FROM (`
        + `SELECT ${columnsSql} FROM public.${quotedIdentifier(expected.table)} `
        + `WHERE ${nonNullSql} `
        + `GROUP BY ${columnsSql} HAVING count(*) > 1) duplicate_groups`,
      ),
    );
    uniqueData.push({
      object: expected.object,
      duplicate_group_count: duplicates?.duplicate_group_count ?? 0n,
      visibility_authoritative:
        visibility.find((entry) => entry.table_name === expected.table)?.visibility_authoritative === true,
    });
  }

  let measuredMinutesSafety: MeasuredMinutesSafetyProbe | null = null;
  const measured = columns.some(
    (row) => row.table_name === 'service_order' && row.column_name === 'measured_minutes',
  );
  if (measured) {
    const [mismatches] = await prisma.$queryRaw<Array<{ mismatch_count: bigint }>>(Prisma.sql`
      SELECT count(*) FILTER (
        WHERE measured_minutes IS DISTINCT FROM CASE
          WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
          ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
        END
      )::bigint AS mismatch_count
      FROM service_order
    `);
    const dependencies = await prisma.$queryRaw<Array<{ dependency_name: string }>>(Prisma.sql`
      SELECT COALESCE(
        con.conname,
        dependent.relname,
        dep.classid::regclass::text || ':' || dep.objid::text
      ) AS dependency_name
      FROM pg_class owner
      JOIN pg_namespace ns ON ns.oid = owner.relnamespace
      JOIN pg_attribute attr ON attr.attrelid = owner.oid
      JOIN pg_depend dep ON dep.refobjid = owner.oid AND dep.refobjsubid = attr.attnum
      LEFT JOIN pg_constraint con
        ON dep.classid = 'pg_constraint'::regclass AND con.oid = dep.objid
      LEFT JOIN pg_class dependent
        ON dep.classid = 'pg_class'::regclass AND dependent.oid = dep.objid
      WHERE ns.nspname = 'public'
        AND owner.relname = 'service_order'
        AND attr.attname = 'measured_minutes'
        AND dep.deptype NOT IN ('i', 'a')
    `);
    measuredMinutesSafety = {
      expected_value_mismatch_count: mismatches?.mismatch_count ?? 0n,
      visibility_authoritative:
        visibility.find((entry) => entry.table_name === 'service_order')?.visibility_authoritative === true,
      unmanaged_dependencies: dependencies
        .map((entry) => entry.dependency_name)
        .filter((name) => !MANAGED_MEASURED_MINUTES_DEPENDENCIES.has(name))
        .sort(),
    };
  }
  return { tables: actualTables, columns, indexes, tableSafety, uniqueData, measuredMinutesSafety };
}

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
