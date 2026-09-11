import { Client } from 'pg';

type ColumnRepair = {
  table: string;
  column: string;
  sql: string;
};

const repairs: ColumnRepair[] = [
  { table: 'app_user', column: 'dha_licence_id', sql: 'ALTER TABLE "app_user" ADD COLUMN IF NOT EXISTS "dha_licence_id" VARCHAR(32)' },
  { table: 'dict_cpt', column: 'is_time_based', sql: 'ALTER TABLE "dict_cpt" ADD COLUMN IF NOT EXISTS "is_time_based" BOOLEAN NOT NULL DEFAULT false' },
  { table: 'prior_auth_policy', column: 'status', sql: 'ALTER TABLE "prior_auth_policy" ADD COLUMN IF NOT EXISTS "status" VARCHAR(32) NOT NULL DEFAULT \'ACTIVE\'' },
  { table: 'scribe_session', column: 'session_type', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "session_type" VARCHAR(20) NOT NULL DEFAULT \'OUTPATIENT\'' },
  { table: 'scribe_session', column: 'audio_bucket_key', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "audio_bucket_key" VARCHAR(512)' },
  { table: 'scribe_session', column: 'audio_duration_seconds', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "audio_duration_seconds" INTEGER' },
  { table: 'scribe_session', column: 'transcript_raw', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "transcript_raw" TEXT' },
  { table: 'scribe_session', column: 'transcript_cleaned', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "transcript_cleaned" TEXT' },
  { table: 'scribe_session', column: 'started_at', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP' },
  { table: 'scribe_session', column: 'completed_at', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "completed_at" TIMESTAMP(3)' },
  { table: 'scribe_session', column: 'created_by', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "created_by" VARCHAR(128) NOT NULL DEFAULT \'\'' },
  { table: 'scribe_session', column: 'updated_by', sql: 'ALTER TABLE "scribe_session" ADD COLUMN IF NOT EXISTS "updated_by" VARCHAR(128) NOT NULL DEFAULT \'\'' },
  { table: 'service_order', column: 'release_block_code', sql: 'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_block_code" VARCHAR(48)' },
  { table: 'service_order', column: 'release_block_reason', sql: 'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_block_reason" TEXT' },
  { table: 'service_order', column: 'release_evaluated_at', sql: 'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_evaluated_at" TIMESTAMP(3)' },
  { table: 'authorization_request', column: 'decision_code', sql: 'ALTER TABLE "authorization_request" ADD COLUMN IF NOT EXISTS "decision_code" VARCHAR(64)' },
  { table: 'authorization_request', column: 'readiness_score', sql: 'ALTER TABLE "authorization_request" ADD COLUMN IF NOT EXISTS "readiness_score" INTEGER' },
  { table: 'authorization_request', column: 'version', sql: 'ALTER TABLE "authorization_request" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1' },
  { table: 'authorization_request', column: 'e_tag', sql: 'ALTER TABLE "authorization_request" ADD COLUMN IF NOT EXISTS "e_tag" UUID NOT NULL DEFAULT gen_random_uuid()' },
  { table: 'authorization_request', column: 'necessity_narrative', sql: 'ALTER TABLE "authorization_request" ADD COLUMN IF NOT EXISTS "necessity_narrative" TEXT NOT NULL DEFAULT \'\'' },
  { table: 'rule_layer_result', column: 'source_register', sql: 'ALTER TABLE "rule_layer_result" ADD COLUMN IF NOT EXISTS "source_register" VARCHAR(64) NOT NULL DEFAULT \'DHA_CPT_POLICY\'' },
  { table: 'rule_layer_result', column: 'rule_key', sql: 'ALTER TABLE "rule_layer_result" ADD COLUMN IF NOT EXISTS "rule_key" VARCHAR(128) NOT NULL DEFAULT \'LEGACY\'' },
  { table: 'rule_layer_result', column: 'version', sql: 'ALTER TABLE "rule_layer_result" ADD COLUMN IF NOT EXISTS "version" VARCHAR(32)' },
  { table: 'rule_layer_result', column: 'inputs_given', sql: 'ALTER TABLE "rule_layer_result" ADD COLUMN IF NOT EXISTS "inputs_given" JSONB' },
  { table: 'document_requirement', column: 'kind', sql: 'ALTER TABLE "document_requirement" ADD COLUMN IF NOT EXISTS "kind" VARCHAR(32) NOT NULL DEFAULT \'Other\'' },
  { table: 'document_requirement', column: 'required_by', sql: 'ALTER TABLE "document_requirement" ADD COLUMN IF NOT EXISTS "required_by" JSONB' },
  { table: 'remittance', column: 'era_meta', sql: 'ALTER TABLE "remittance" ADD COLUMN IF NOT EXISTS "era_meta" JSONB NOT NULL DEFAULT \'{}\'::jsonb' },
];

async function existingColumns(client: Client): Promise<Set<string>> {
  const tables = [...new Set(repairs.map((repair) => repair.table))];
  const result = await client.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [tables],
  );
  return new Set(result.rows.map((row) => `${row.table_name}.${row.column_name}`));
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const before = await existingColumns(client);
    const missing = repairs.filter((repair) => !before.has(`${repair.table}.${repair.column}`));
    console.log(`RCM seed schema column repair: ${apply ? 'APPLY' : 'DRY RUN'}`);
    console.log(`Missing columns: ${missing.length}`);
    for (const repair of missing) console.log(`- ${repair.table}.${repair.column}`);
    if (!apply) return;

    await client.query('BEGIN');
    try {
      for (const repair of missing) await client.query(repair.sql);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }

    const after = await existingColumns(client);
    const stillMissing = repairs.filter((repair) => !after.has(`${repair.table}.${repair.column}`));
    if (stillMissing.length > 0) {
      throw new Error(`Columns still missing: ${stillMissing.map((repair) => `${repair.table}.${repair.column}`).join(', ')}`);
    }
    console.log('RCM seed schema columns verified.');
  } finally {
    await client.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
