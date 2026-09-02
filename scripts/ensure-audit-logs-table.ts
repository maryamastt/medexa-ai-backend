import 'dotenv/config';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const url =
    process.env.DATABASE_URL ??
    'postgresql://medexa:medexa@localhost:5432/medexa';
  const pool = new Pool({ connectionString: url });

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId" varchar NOT NULL,
        "tenantId" varchar NOT NULL,
        action varchar NOT NULL,
        resource varchar NOT NULL,
        metadata jsonb,
        "createdAt" timestamp NOT NULL DEFAULT NOW()
      )
    `);
    process.stdout.write('audit_logs table ready\n');
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
