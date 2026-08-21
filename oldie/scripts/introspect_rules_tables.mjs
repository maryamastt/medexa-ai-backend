import fs from "fs";
import pg from "pg";

const env = Object.fromEntries(
  fs
    .readFileSync(".env", "utf8")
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
const c = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
});
await c.connect();
for (const t of [
  "rule",
  "rule_version",
  "admission_rule",
  "regulatory_rule",
  "brvr_rule",
]) {
  const r = await c.query(
    `select column_name, data_type, is_nullable
     from information_schema.columns
     where table_name=$1
     order by ordinal_position`,
    [t]
  );
  console.log("==", t);
  for (const row of r.rows) {
    console.log(row.column_name, row.data_type, row.is_nullable);
  }
}
await c.end();
