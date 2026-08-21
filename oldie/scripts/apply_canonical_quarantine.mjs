/**
 * Apply Group D canonical_quarantine + record django migration.
 * Optionally report Group K rule counts.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.trim().startsWith("#") && l.includes("="))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1)];
    })
);
const url = (env.MIGRATOR_DATABASE_URL || env.DATABASE_URL).replace(
  "sslmode=require",
  "sslmode=no-verify"
);
const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
});

await client.connect();
console.log("connected");

await client.query("BEGIN");
try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS canonical_quarantine (
      id uuid PRIMARY KEY,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      deleted_at timestamptz NULL,
      created_by varchar(128) NOT NULL DEFAULT '',
      updated_by varchar(128) NOT NULL DEFAULT '',
      resource_type text NOT NULL,
      issues jsonb NOT NULL DEFAULT '[]'::jsonb,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      profile_version text NOT NULL,
      tenant_id uuid NOT NULL REFERENCES tenant(id) DEFERRABLE INITIALLY DEFERRED
    );
  `);

  const tenantTables = await client.query(`
    select table_name from information_schema.tables
    where table_schema='public' and table_name = 'tenant'
  `);
  console.log(
    "tenant_tables:",
    tenantTables.rows.map((r) => r.table_name)
  );

  await client.query(`
    CREATE INDEX IF NOT EXISTS canonical_q_tenant__idx
      ON canonical_quarantine (tenant_id, resource_type, created_at DESC);
  `);

  // django_migrations bookkeeping for canonical.0001_initial
  const exists = await client.query(
    `select 1 from django_migrations where app=$1 and name=$2`,
    ["canonical", "0001_initial"]
  );
  if (exists.rowCount === 0) {
    await client.query(
      `insert into django_migrations (app, name, applied) values ($1,$2, now())`,
      ["canonical", "0001_initial"]
    );
    console.log("recorded django_migrations canonical.0001_initial");
  } else {
    console.log("django_migrations canonical.0001_initial already present");
  }

  await client.query("COMMIT");
  console.log("canonical_quarantine ready");
} catch (e) {
  await client.query("ROLLBACK");
  console.error("FAILED:", e.message);
  process.exitCode = 1;
}

const counts = await client.query(`
  select 'rule' as t, count(*)::int as c from rule
  union all select 'admission_rule', count(*)::int from admission_rule
  union all select 'regulatory_rule', count(*)::int from regulatory_rule
  union all select 'brvr_rule', count(*)::int from brvr_rule
  union all select 'rule_version', count(*)::int from rule_version
  union all select 'canonical_quarantine', count(*)::int from canonical_quarantine
`);
for (const r of counts.rows) console.log(r.t + ":", r.c);

await client.end();
