/**
 * Seed Group K baseline fixtures into Supabase (idempotent upsert).
 * Mirrors apps/rules/baseline.py without requiring Django on this machine.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir = path.join(root, "apps", "rules", "fixtures", "baseline_v1");

function loadEnv() {
  return Object.fromEntries(
    fs
      .readFileSync(path.join(root, ".env"), "utf8")
      .split(/\r?\n/)
      .filter((l) => l && !l.trim().startsWith("#") && l.includes("="))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i), l.slice(i + 1)];
      })
  );
}

function uuid() {
  return crypto.randomUUID();
}

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(fixtureDir, name), "utf8"));
}

const REJECTED = new Set([
  "REJECTED_DEMO",
  "PRIVATE_SOURCE_REQUIRED",
  "CONFLICTING_SOURCE",
]);

const env = loadEnv();
const url = (env.MIGRATOR_DATABASE_URL || env.DATABASE_URL).replace(
  "sslmode=require",
  "sslmode=no-verify"
);
const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
});

const catalog = loadJson("catalog.json");
const actor = catalog.actor || "baseline-v1.0-seed";
const rulesetVersion = catalog.ruleset_version || "2026.08-public";
const effectiveFrom = "2026-08-10";
const now = new Date().toISOString();

const report = { created: {}, updated: {} };
function bump(table, kind) {
  report[kind][table] = (report[kind][table] || 0) + 1;
}

await client.connect();
console.log("connected; seeding Group K baseline", catalog.version);

await client.query("BEGIN");
try {
  const rules = loadJson("rules.json");
  const admissions = loadJson("admission_rules.json");
  const regulatory = loadJson("regulatory_rules.json");
  const brvr = loadJson("brvr_rules.json");

  for (const row of [...rules, ...admissions, ...regulatory, ...brvr]) {
    if (REJECTED.has(row.baseline_status)) {
      throw new Error(`Rejected baseline row must not seed: ${JSON.stringify(row)}`);
    }
  }

  for (const row of rules) {
    const existing = await client.query(
      `select id from rule where code=$1 and tenant_id is null and deleted_at is null limit 1`,
      [row.code]
    );
    const defaults = [
      "Medexa",
      row.payer || null,
      row.workflow_step || "Pre-Authorization",
      row.scope,
      row.condition || "",
      row.handling,
      row.provenance,
      row.status,
      effectiveFrom,
      actor,
    ];
    let ruleId;
    if (existing.rowCount === 0) {
      ruleId = uuid();
      await client.query(
        `insert into rule (
          id, tenant_id, code, source, payer, workflow_step, scope, condition,
          handling, provenance, status, effective_from, created_at, updated_at,
          created_by, updated_by, deleted_at, added_from, effective_to
        ) values (
          $1, null, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11::date, $12::timestamptz, $12::timestamptz,
          $13, $13, null, null, null
        )`,
        [ruleId, row.code, ...defaults.slice(0, 8), defaults[8], now, actor]
      );
      bump("rule", "created");
    } else {
      ruleId = existing.rows[0].id;
      await client.query(
        `update rule set
          source=$2, payer=$3, workflow_step=$4, scope=$5, condition=$6,
          handling=$7, provenance=$8, status=$9, effective_from=$10::date,
          updated_at=$11::timestamptz, updated_by=$12
         where id=$1`,
        [ruleId, ...defaults, now, actor]
      );
      bump("rule", "updated");
    }

    if (row.status === "Active") {
      const vers = await client.query(
        `select 1 from rule_version where rule_id=$1 limit 1`,
        [ruleId]
      );
      if (vers.rowCount === 0) {
        await client.query(
          `insert into rule_version (
            id, rule_id, version, ruleset_version, effective_date, effective_to,
            condition, outcome, reason_code, text, definition, published_by,
            published_at, created_at
          ) values (
            $1, $2, 1, $3, $4::date, null,
            $5, $6, $7, $8, null, $9,
            $10::timestamptz, $10::timestamptz
          )`,
          [
            uuid(),
            ruleId,
            rulesetVersion,
            effectiveFrom,
            row.condition || "",
            row.outcome || "Warning",
            row.reason_code || "",
            row.handling,
            actor,
            now,
          ]
        );
        bump("rule_version", "created");
      }
    }
  }

  for (const row of admissions) {
    const existing = await client.query(
      `select id from admission_rule where code=$1 and tenant_id is null limit 1`,
      [row.code]
    );
    if (existing.rowCount === 0) {
      await client.query(
        `insert into admission_rule (
          id, tenant_id, code, payer, scope, condition, handling, provenance,
          status, created_at, updated_at, created_by, updated_by
        ) values (
          $1, null, $2, $3, $4, $5, $6, $7,
          $8, $9::timestamptz, $9::timestamptz, $10, $10
        )`,
        [
          uuid(),
          row.code,
          row.payer,
          row.scope,
          row.condition || "",
          row.handling,
          row.provenance,
          row.status,
          now,
          actor,
        ]
      );
      bump("admission_rule", "created");
    } else {
      await client.query(
        `update admission_rule set
          payer=$2, scope=$3, condition=$4, handling=$5, provenance=$6,
          status=$7, updated_at=$8::timestamptz, updated_by=$9
         where id=$1`,
        [
          existing.rows[0].id,
          row.payer,
          row.scope,
          row.condition || "",
          row.handling,
          row.provenance,
          row.status,
          now,
          actor,
        ]
      );
      bump("admission_rule", "updated");
    }
  }

  for (const row of regulatory) {
    const existing = await client.query(
      `select id from regulatory_rule where key=$1 limit 1`,
      [row.key]
    );
    if (existing.rowCount === 0) {
      await client.query(
        `insert into regulatory_rule (
          id, key, category, title, short_label, citation, summary, full_text,
          deadline_days, stages, penalty_aed, penalty_note, authority, custom,
          created_at, updated_at
        ) values (
          $1,$2,$3,$4,$5,$6,$7,$8,
          $9,$10::jsonb,$11,$12,$13,$14,
          $15::timestamptz,$15::timestamptz
        )`,
        [
          uuid(),
          row.key,
          row.category,
          row.title,
          row.short_label || null,
          row.citation,
          row.summary,
          row.full_text,
          row.deadline_days ?? null,
          row.stages == null ? null : JSON.stringify(row.stages),
          row.penalty_aed ?? null,
          row.penalty_note ?? null,
          row.authority,
          Boolean(row.custom),
          now,
        ]
      );
      bump("regulatory_rule", "created");
    } else {
      await client.query(
        `update regulatory_rule set
          category=$2, title=$3, short_label=$4, citation=$5, summary=$6,
          full_text=$7, deadline_days=$8, stages=$9, penalty_aed=$10,
          penalty_note=$11, authority=$12, custom=$13, updated_at=$14::timestamptz
         where id=$1`,
        [
          existing.rows[0].id,
          row.category,
          row.title,
          row.short_label || null,
          row.citation,
          row.summary,
          row.full_text,
          row.deadline_days ?? null,
          row.stages == null ? null : JSON.stringify(row.stages),
          row.penalty_aed ?? null,
          row.penalty_note ?? null,
          row.authority,
          Boolean(row.custom),
          now,
        ]
      );
      bump("regulatory_rule", "updated");
    }
  }

  for (const row of brvr) {
    const existing = await client.query(
      `select id from brvr_rule where ecl_vr_id=$1 limit 1`,
      [row.ecl_vr_id]
    );
    if (existing.rowCount === 0) {
      await client.query(
        `insert into brvr_rule (
          id, created_at, updated_at, ecl_vr_id, object, element,
          rule, transactions, local
        ) values (
          $1, $2::timestamptz, $2::timestamptz, $3, $4, $5,
          $6, $7::jsonb, $8
        )`,
        [
          uuid(),
          now,
          row.ecl_vr_id,
          row.object,
          row.element,
          row.rule,
          JSON.stringify(row.transactions || []),
          Boolean(row.local),
        ]
      );
      bump("brvr_rule", "created");
    } else {
      await client.query(
        `update brvr_rule set
          object=$2, element=$3, rule=$4, transactions=$5::jsonb, local=$6,
          updated_at=$7::timestamptz
         where id=$1`,
        [
          existing.rows[0].id,
          row.object,
          row.element,
          row.rule,
          JSON.stringify(row.transactions || []),
          Boolean(row.local),
          now,
        ]
      );
      bump("brvr_rule", "updated");
    }
  }

  await client.query("COMMIT");
  console.log("SEED_OK", JSON.stringify(report));
} catch (e) {
  await client.query("ROLLBACK");
  console.error("SEED_FAILED:", e.message);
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
