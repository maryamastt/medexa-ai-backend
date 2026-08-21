/**
 * Supabase connectivity check (no secrets printed).
 * Usage: node scripts/supabase_check.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const envPath = path.join(root, ".env");

function loadEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    out[t.slice(0, i)] = t.slice(i + 1);
  }
  return out;
}

const env = loadEnv(envPath);
const url = env.MIGRATOR_DATABASE_URL || env.DATABASE_URL;
if (!url) {
  console.error("No DATABASE_URL / MIGRATOR_DATABASE_URL in .env");
  process.exit(1);
}
const u = new URL(url);
console.log("host:", u.hostname);
console.log("port:", u.port || "5432");
console.log("db:", u.pathname);
console.log("user:", u.username);
console.log("sslmode:", u.searchParams.get("sslmode"));

const client = new pg.Client({
  connectionString: url.replace("sslmode=require", "sslmode=no-verify"),
  ssl: { rejectUnauthorized: false },
});

try {
  await client.connect();
  const ver = await client.query("select version()");
  console.log("connected:", String(ver.rows[0].version).slice(0, 60) + "...");
  const tables = await client.query(`
    select table_name
    from information_schema.tables
    where table_schema = 'public'
      and table_type = 'BASE TABLE'
    order by table_name
  `);
  const names = tables.rows.map((r) => r.table_name);
  console.log("table_count:", names.length);
  for (const want of [
    "rule",
    "admission_rule",
    "regulatory_rule",
    "brvr_rule",
    "rule_version",
    "canonical_quarantine",
    "django_migrations",
    "patient",
    "eligibility_check",
    "audit_event",
    "provenance",
  ]) {
    console.log(want + ":", names.includes(want) ? "YES" : "MISSING");
  }
  const mig = await client.query(`
    select app, name from django_migrations
    where app in ('rules','canonical','claims','audit','eligibility')
    order by app, name
  `).catch(() => ({ rows: [] }));
  console.log("django_migrations_sample:", mig.rows.length);
  for (const r of mig.rows.slice(0, 40)) {
    console.log(" ", r.app + "." + r.name);
  }
} catch (e) {
  console.error("CONNECT_FAILED:", e.message);
  process.exitCode = 2;
} finally {
  await client.end().catch(() => {});
}
