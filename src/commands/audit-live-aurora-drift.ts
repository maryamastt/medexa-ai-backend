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
import { RCM_SCHEMA_CONTRACTS, type RcmConstraintRow, type RcmDataProbe, type RcmSecurityRow } from './rcm-seed-schema';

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
  const tables = [...new Set([...objects.map((object) => object.split('.')[0]),
    ...RCM_SCHEMA_CONTRACTS.flatMap((c) => [c.table, c.referenceTable].filter((t): t is string => Boolean(t)))])].sort();
  const tableRows = await prisma.$queryRaw<Array<{ table_name: string }>>(Prisma.sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name IN (${Prisma.join(tables)})
  `);
  const actualTables = tableRows.map((row) => row.table_name);
  // information_schema can hide objects from unprivileged roles. Public
  // catalog existence must not be mistaken for a safe missing-table repair.
  const rcmRelations = await prisma.$queryRaw<Array<{ name: string; kind: string }>>(Prisma.sql`
    SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN (${Prisma.join(tables)})
  `);
  for (const relation of rcmRelations) {
    if (['r', 'p'].includes(relation.kind) && !actualTables.includes(relation.name)) actualTables.push(relation.name);
  }
  const columns = await prisma.$queryRaw<SchemaColumnRow[]>(Prisma.sql`
    SELECT table_name, column_name, data_type, udt_name, udt_schema, domain_name, is_nullable, column_default,
           character_maximum_length, datetime_precision, numeric_precision, numeric_scale, is_generated, generation_expression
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
           pg_get_expr(pi.indexprs, pi.indrelid) AS expressions,
           (pi.indisready AND pi.indnatts = pi.indnkeyatts AND am.amname = 'btree'
             AND NOT EXISTS (SELECT 1 FROM unnest(pi.indoption) opt WHERE opt <> 0)
             AND NOT EXISTS (SELECT 1 FROM unnest(pi.indclass) oc JOIN pg_opclass opc ON opc.oid = oc WHERE NOT opc.opcdefault)
             AND NOT EXISTS (SELECT 1 FROM unnest(pi.indkey::smallint[], pi.indcollation::oid[]) kc(attnum, coll)
               JOIN pg_attribute ca ON ca.attrelid = tbl.oid AND ca.attnum = kc.attnum WHERE kc.coll <> ca.attcollation)) AS canonical_semantics
    FROM pg_index pi
    JOIN pg_class idx ON idx.oid = pi.indexrelid
    JOIN pg_class tbl ON tbl.oid = pi.indrelid
    JOIN pg_am am ON am.oid = idx.relam
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    LEFT JOIN LATERAL unnest(pi.indkey) WITH ORDINALITY AS keys(attnum, ordinality) ON true
    LEFT JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = keys.attnum
    WHERE ns.nspname = 'public'
    GROUP BY tbl.relname, idx.relname, pi.indexrelid, pi.indisunique, pi.indisvalid,
             pi.indpred, pi.indrelid, pi.indexprs, pi.indisready, pi.indnatts, pi.indnkeyatts,
             am.amname, pi.indoption, pi.indclass, pi.indkey, pi.indcollation, tbl.oid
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
  const [role] = await prisma.$queryRaw<Array<{ can_bypass: boolean }>>(Prisma.sql`
    SELECT (rolsuper OR rolbypassrls) AS can_bypass FROM pg_roles WHERE rolname = current_user
  `);
  const catalogColumns = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>(Prisma.sql`
    SELECT c.relname AS table_name, a.attname AS column_name FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN (${Prisma.join(tables)}) AND a.attnum > 0 AND NOT a.attisdropped
  `);
  for (const c of catalogColumns) {
    if (!columns.some((r) => r.table_name === c.table_name && r.column_name === c.column_name)) {
      columns.push({ ...c, data_type: 'UNAVAILABLE', udt_name: 'UNAVAILABLE', is_nullable: 'UNAVAILABLE', column_default: null });
    }
  }
  const rcmEnums = await prisma.$queryRaw<NonNullable<LiveAuroraCatalogSnapshot['rcmEnums']>>(Prisma.sql`
    SELECT t.typname AS type_name, array_agg(e.enumlabel ORDER BY e.enumsortorder)::text[] AS labels
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_enum e ON e.enumtypid = t.oid WHERE n.nspname = 'public' AND t.typname = 'QueryStatus'
    GROUP BY t.typname
  `);
  const rcmConstraints = await prisma.$queryRaw<RcmConstraintRow[]>(Prisma.sql`
    SELECT t.relname AS table_name, c.conname AS constraint_name, c.contype::text AS constraint_type,
      ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, pos)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.pos) AS columns,
      ft.relname AS foreign_table, fn.nspname AS foreign_schema,
      ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num, pos)
        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num ORDER BY k.pos) AS foreign_columns,
      c.confdeltype::text AS on_delete, c.confupdtype::text AS on_update,
      c.convalidated AS validated, c.condeferrable AS deferrable, pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    LEFT JOIN pg_class ft ON ft.oid = c.confrelid LEFT JOIN pg_namespace fn ON fn.oid = ft.relnamespace
    WHERE n.nspname = 'public' AND t.relname IN (${Prisma.join(tables)})
  `);
  const rcmSecurity = await prisma.$queryRaw<RcmSecurityRow[]>(Prisma.sql`
    SELECT t.relname AS table_name, t.relrowsecurity AS enabled, t.relforcerowsecurity AS forced,
      (SELECT count(*)::int FROM pg_policy p2 WHERE p2.polrelid = t.oid) AS policy_count,
      p.polname AS policy_name, p.polcmd::text AS command, p.polpermissive AS permissive,
      ARRAY(SELECT CASE WHEN rid = 0 THEN 'public' ELSE pg_get_userbyid(rid)::text END FROM unnest(p.polroles) rid) AS roles,
      pg_get_expr(p.polqual, p.polrelid) AS using_expression, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
    FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace LEFT JOIN pg_policy p ON p.polrelid = t.oid
    WHERE n.nspname = 'public' AND t.relkind IN ('r', 'p') AND t.relname IN (${Prisma.join(tables)})
  `);
  const rcmFunctions = await prisma.$queryRaw<NonNullable<LiveAuroraCatalogSnapshot['rcmFunctions']>>(Prisma.sql`
    SELECT p.proname AS name, p.pronargs::int AS argument_count, l.lanname AS language,
      p.prorettype::regtype::text AS return_type, p.prosecdef AS security_definer,
      p.proconfig AS configuration, p.prosrc AS body
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
    WHERE n.nspname = 'public' AND p.proname IN (${Prisma.join(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'function').map((c) => c.name))})
  `);
  const rcmTriggers = await prisma.$queryRaw<NonNullable<LiveAuroraCatalogSnapshot['rcmTriggers']>>(Prisma.sql`
    SELECT t.relname AS table_name, g.tgname AS name, g.tgtype::int AS trigger_type, g.tgenabled::text AS enabled,
      p.proname AS function_name, pn.nspname AS function_schema, g.tgqual IS NOT NULL AS has_condition, g.tgnargs::int AS argument_count
    FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_proc p ON p.oid = g.tgfoid JOIN pg_namespace pn ON pn.oid = p.pronamespace
    WHERE n.nspname = 'public' AND NOT g.tgisinternal AND t.relname IN (${Prisma.join(tables)})
  `);
  const rcmData: RcmDataProbe[] = [];
  const hasColumn = (table: string, column: string) => columns.some((c) => c.table_name === table && c.column_name === column);
  const visible = (table: string) => visibility.some((v) => v.table_name === table && v.visibility_authoritative === true);
  const appealDraftSafety = await probeAppealDraftJson(prisma,
    columns.some((c) => c.table_name === 'appeal' && c.column_name === 'appeal_draft' && c.udt_name === 'text' && c.udt_schema === 'pg_catalog'),
    visible('appeal'));
  for (const c of RCM_SCHEMA_CONTRACTS) {
    if (!actualTables.includes(c.table) || !visible(c.table)) continue;
    let sql: string | null = null;
    if ((c.kind === 'index' || c.kind === 'primary_key') && c.unique && c.columns!.every((name) => hasColumn(c.table, name))) {
      const keys = c.columns!.map(quotedIdentifier).join(', ');
      const notNull = c.columns!.map((name) => `${quotedIdentifier(name)} IS NOT NULL`).join(' AND ');
      const nulls = c.kind === 'primary_key' ? ` + (SELECT count(*) FROM public.${quotedIdentifier(c.table)} WHERE NOT (${notNull}))` : '';
      sql = `SELECT ((SELECT count(*) FROM (SELECT ${keys} FROM public.${quotedIdentifier(c.table)} WHERE ${notNull} GROUP BY ${keys} HAVING count(*) > 1) duplicates)${nulls})::bigint AS violation_count`;
    } else if (c.kind === 'foreign_key' && visible(c.referenceTable!) && hasColumn(c.table, c.columns![0]) && hasColumn(c.referenceTable!, c.referenceColumn!)) {
      // Do not execute a potentially invalid comparison on mismatched physical types.
      const child = columns.find((r) => r.table_name === c.table && r.column_name === c.columns![0]);
      const parent = columns.find((r) => r.table_name === c.referenceTable && r.column_name === c.referenceColumn);
      if (child?.udt_name !== 'uuid' || parent?.udt_name !== 'uuid') continue;
      sql = `SELECT count(*)::bigint AS violation_count FROM public.${quotedIdentifier(c.table)} child WHERE child.${quotedIdentifier(c.columns![0])} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.${quotedIdentifier(c.referenceTable!)} parent WHERE parent.${quotedIdentifier(c.referenceColumn!)} = child.${quotedIdentifier(c.columns![0])})`;
    } else if (c.kind === 'check' && ['status', 'response_note_id', 'responded_at', 'closed_at'].every((name) => hasColumn(c.table, name))) {
      sql = `SELECT count(*)::bigint AS violation_count FROM public.${quotedIdentifier(c.table)} WHERE NOT (${c.expression})`;
    }
    if (sql) {
      const [probe] = await prisma.$queryRaw<Array<{ violation_count: bigint }>>(Prisma.raw(sql));
      rcmData.push({ object: c.object, violation_count: probe?.violation_count ?? -1n, visibility_authoritative: true });
    }
  }
  return { tables: actualTables, columns, indexes, tableSafety, uniqueData, measuredMinutesSafety,
    appealDraftSafety, canBypassRls: role?.can_bypass === true, rcmRelations, rcmEnums, rcmConstraints, rcmSecurity, rcmFunctions, rcmTriggers, rcmData };
}

/** No values leave PostgreSQL. Unsupported validation or incomplete visibility fails closed. */
export async function probeAppealDraftJson(prisma: CatalogClient, isText: boolean, authoritative: boolean): Promise<LiveAuroraCatalogSnapshot['appealDraftSafety']> {
  if (!isText) return undefined;
  const proof = { visibility_authoritative: authoritative, validation_supported: false, invalid_json_count: null as bigint | null };
  if (!authoritative) return proof;
  const [capability] = await prisma.$queryRaw<Array<{ supported: boolean }>>(Prisma.sql`
    SELECT pg_catalog.to_regprocedure('pg_catalog.pg_input_is_valid(text,text)') IS NOT NULL AS supported
  `);
  if (capability?.supported !== true) return proof;
  const [count] = await prisma.$queryRaw<Array<{ invalid_json_count: bigint }>>(Prisma.sql`
    SELECT count(*)::bigint AS invalid_json_count FROM public.appeal
    WHERE appeal_draft IS NOT NULL
      AND pg_catalog.pg_input_is_valid(appeal_draft, 'pg_catalog.jsonb') IS DISTINCT FROM TRUE
  `);
  return { ...proof, validation_supported: true, invalid_json_count: count?.invalid_json_count ?? null };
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
