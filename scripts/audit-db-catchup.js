/* Read-only PostgreSQL catalog audit for the local database catch-up task. */
const { Client } = require('pg');

const AFFECTED_TABLES = [
  'patient',
  'denial_code',
  'canonical_quarantine',
  'dict_icd10cm',
  'dict_cpt',
  'dict_ddc',
  'dict_irdrg',
  'payer',
  'facility',
  'app_user',
  'tenant',
  'encounter',
  'diagnosis',
  'service_line',
];

async function main() {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error('Refusing to audit a non-local PostgreSQL host.');
  }

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  const overview = await client.query(`
    SELECT current_database() AS database_name,
           version() AS postgres_version,
           current_user AS database_user
  `);
  const schemas = await client.query(`
    SELECT schema_name
    FROM information_schema.schemata
    WHERE schema_name NOT LIKE 'pg_temp_%'
      AND schema_name NOT LIKE 'pg_toast_temp_%'
    ORDER BY schema_name
  `);
  const tableCount = await client.query(`
    SELECT count(*)::int AS table_count
    FROM information_schema.tables
    WHERE table_type = 'BASE TABLE'
      AND table_schema NOT IN ('pg_catalog', 'information_schema')
  `);
  const migrationHistory = await client.query(`
    SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists
  `);
  const rowEstimates = await client.query(`
    SELECT wanted.table_name,
           CASE WHEN c.oid IS NULL THEN NULL ELSE GREATEST(c.reltuples::bigint, 0) END AS approximate_rows
    FROM unnest($1::text[]) AS wanted(table_name)
    LEFT JOIN pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_class c ON c.relnamespace = n.oid
                        AND c.relname = wanted.table_name
                        AND c.relkind IN ('r', 'p')
    ORDER BY wanted.table_name
  `, [AFFECTED_TABLES]);
  const exactCounts = {};
  for (const table of AFFECTED_TABLES) {
    const exists = rowEstimates.rows.find((row) => row.table_name === table)?.approximate_rows !== null;
    exactCounts[table] = exists
      ? Number((await client.query(`SELECT count(*)::int AS count FROM public.${table}`)).rows[0].count)
      : null;
  }
  const compatibilityChecks = await client.query(`
    SELECT
      (SELECT count(*)::int FROM patient) AS patient_rows,
      (SELECT count(*)::int FROM patient WHERE mrn IS NULL) AS patient_null_mrn,
      (SELECT count(*)::int FROM denial_code) AS denial_code_rows,
      (SELECT count(*)::int FROM encounter) AS encounter_rows,
      (SELECT count(*)::int FROM diagnosis) AS diagnosis_rows,
      (SELECT count(*)::int FROM service_line) AS service_line_rows,
      (SELECT count(*)::int FROM patient p LEFT JOIN tenant t ON t.id = p.tenant_id WHERE t.id IS NULL) AS patient_orphan_tenants,
      (SELECT count(*)::int FROM facility f LEFT JOIN tenant t ON t.id = f.tenant_id WHERE t.id IS NULL) AS facility_orphan_tenants
  `);
  const qaReferences = await client.query(`
    SELECT 'app_user' AS kind, u.cognito_sub AS code, t.slug AS tenant_slug, u.status AS status
    FROM app_user u JOIN tenant t ON t.id = u.tenant_id
    UNION ALL
    SELECT 'facility', f.code, t.slug, CASE WHEN f.active THEN 'ACTIVE' ELSE 'INACTIVE' END
    FROM facility f JOIN tenant t ON t.id = f.tenant_id
    UNION ALL
    SELECT 'payer', p.payer_code, NULL, CASE WHEN p.active THEN 'ACTIVE' ELSE 'INACTIVE' END
    FROM payer p
    ORDER BY kind, code
  `);
  const requiredNowVerification = await client.query(`
    SELECT
      to_regclass('public.canonical_quarantine') IS NOT NULL AS canonical_quarantine,
      to_regclass('public.supporting_document') IS NOT NULL AS supporting_document,
      (SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'patient' AND column_name IN ('emirates_id', 'full_name')) AS patient_projection_columns,
      (SELECT count(*) = 7 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'denial_code' AND column_name IN ('root_cause_family', 'evidence_category', 'fwa_flag', 'payer_specific_note', 'effective_from', 'effective_to', 'imported_at')) AS denial_code_columns,
      (SELECT count(*) = 4 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'encounter' AND column_name IN ('visit_id', 'coverage_id', 'attested_at', 'version')) AS encounter_columns,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'service_line' AND column_name = 'encounter_id') AS service_line_encounter,
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EncounterType') AS encounter_enum,
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DiagnosisType') AS diagnosis_enum,
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ActivityCodeSystem') AS activity_code_enum
  `);
  const testOwnedRows = await client.query(`
    SELECT
      (SELECT count(*)::int FROM canonical_quarantine WHERE created_by LIKE 'wp26-wp27-qa-%' OR created_by LIKE 'wp26-wp27-regression-%') AS quarantine,
      (SELECT count(*)::int FROM patient WHERE created_by LIKE 'wp26-wp27-qa-%' OR created_by LIKE 'wp26-wp27-regression-%') AS patient,
      (SELECT count(*)::int FROM encounter WHERE created_by LIKE 'wp26-wp27-qa-%' OR created_by LIKE 'wp26-wp27-regression-%') AS encounter,
      (SELECT count(*)::int FROM tenant WHERE slug LIKE 'wp26-other-%') AS temporary_tenant
  `);
  const columns = await client.query(`
    SELECT table_name, ordinal_position, column_name, data_type, udt_name,
           is_nullable, column_default, character_maximum_length,
           numeric_precision, numeric_scale
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY($1::text[])
    ORDER BY table_name, ordinal_position
  `, [AFFECTED_TABLES]);
  const indexes = await client.query(`
    SELECT tablename AS table_name, indexname AS index_name, indexdef AS definition
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = ANY($1::text[])
    ORDER BY tablename, indexname
  `, [AFFECTED_TABLES]);
  const constraints = await client.query(`
    SELECT c.relname AS table_name,
           con.conname AS constraint_name,
           CASE con.contype
             WHEN 'p' THEN 'PRIMARY KEY'
             WHEN 'f' THEN 'FOREIGN KEY'
             WHEN 'u' THEN 'UNIQUE'
             WHEN 'c' THEN 'CHECK'
             WHEN 'x' THEN 'EXCLUSION'
             ELSE con.contype::text
           END AS constraint_type,
           pg_get_constraintdef(con.oid, true) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
    ORDER BY c.relname, con.conname
  `, [AFFECTED_TABLES]);

  console.log(JSON.stringify({
    safety: { hostCategory: 'LOCAL' },
    overview: overview.rows[0],
    schemas: schemas.rows.map((row) => row.schema_name),
    tableCount: tableCount.rows[0].table_count,
    prismaMigrationsExists: migrationHistory.rows[0].exists,
    rowEstimates: rowEstimates.rows,
    exactCounts,
    compatibilityChecks: compatibilityChecks.rows[0],
    qaReferences: qaReferences.rows,
    requiredNowVerification: requiredNowVerification.rows[0],
    testOwnedRows: testOwnedRows.rows[0],
    columns: columns.rows,
    indexes: indexes.rows,
    constraints: constraints.rows,
  }, null, 2));

  await client.end();
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
