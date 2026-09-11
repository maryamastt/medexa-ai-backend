/**
 * consultation_seed.ts
 *
 * Ensures the `consultation_note.scribe_session_id` column, `scribe_session` table,
 * index, and foreign key constraints exist in the target PostgreSQL database.
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/consultation_seed.ts
 *   or:
 *   npm run seed:consultation
 */
import 'dotenv/config';
import { Pool } from 'pg';

function getDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }

  const host = process.env.DB_HOST;
  const port = process.env.DB_PORT || '5432';
  const name = process.env.DB_NAME || 'medexa';
  const user = process.env.DB_USER || 'postgres';
  const password = process.env.DB_PASSWORD || '';

  if (host) {
    const auth = password ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : `${encodeURIComponent(user)}@`;
    return `postgresql://${auth}${host}:${port}/${name}?sslmode=require`;
  }

  return 'postgresql://medexa:medexa@localhost:5432/medexa';
}

async function main() {
  const url = getDatabaseUrl();
  console.log(`[consultation_seed] Connecting to database (${url.replace(/:[^:@]+@/, ':****@')})...`);

  const isLocal = url.includes('localhost') || url.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: url,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });

  const client = await pool.connect();

  try {
    console.log('[consultation_seed] 1. Ensuring table "scribe_session" exists...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS "scribe_session" (
        "id" UUID NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" UUID NOT NULL,
        "patient_id" UUID,
        "encounter_id" UUID,
        "clinician_id" UUID,
        "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "scribe_session_pkey" PRIMARY KEY ("id")
      );
    `);

    // Enable RLS if tenant_id column is present
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables WHERE table_name = 'scribe_session'
        ) THEN
          ALTER TABLE "scribe_session" ENABLE ROW LEVEL SECURITY;
          ALTER TABLE "scribe_session" FORCE ROW LEVEL SECURITY;
          IF NOT EXISTS (
            SELECT 1 FROM pg_policies WHERE tablename = 'scribe_session' AND policyname = 'tenant_isolation'
          ) THEN
            CREATE POLICY tenant_isolation ON "scribe_session"
              FOR ALL
              USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
          END IF;
        END IF;
      END $$;
    `);

    console.log('[consultation_seed] 2. Ensuring column "consultation_note.scribe_session_id" exists...');
    await client.query(`
      ALTER TABLE "consultation_note"
      ADD COLUMN IF NOT EXISTS "scribe_session_id" UUID;
    `);

    console.log('[consultation_seed] 3. Ensuring index "consultation_note_scribe_session_id_idx" exists...');
    await client.query(`
      CREATE INDEX IF NOT EXISTS "consultation_note_scribe_session_id_idx"
      ON "consultation_note"("scribe_session_id");
    `);

    console.log('[consultation_seed] 4. Ensuring foreign key constraint exists...');
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'consultation_note_scribe_session_id_fkey'
        ) THEN
          ALTER TABLE "consultation_note"
          ADD CONSTRAINT "consultation_note_scribe_session_id_fkey"
          FOREIGN KEY ("scribe_session_id") REFERENCES "scribe_session"("id")
          ON DELETE SET NULL ON UPDATE CASCADE;
        END IF;
      END $$;
    `);

    // Verify
    const verifyRes = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'consultation_note' AND column_name = 'scribe_session_id';
    `);

    if (verifyRes.rows.length > 0) {
      console.log('[consultation_seed] VERIFIED: consultation_note.scribe_session_id is present in schema:', verifyRes.rows[0]);
    } else {
      throw new Error('Verification failed: consultation_note.scribe_session_id was not found after migration.');
    }

    console.log('[consultation_seed] Seed completed successfully!');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[consultation_seed] Error applying seed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
