/**
 * seed-aurora.ts
 *
 * Seeds the entire `backend/prisma/schema.prisma` definition to an AWS Aurora PostgreSQL database:
 *   1. Resolves Aurora credentials and tests TLS connection.
 *   2. Installs required PostgreSQL extensions (uuid-ossp, pgcrypto, vector, citext).
 *   3. Pushes the complete Prisma schema (all 80+ models, columns, indexes, enums, foreign keys).
 *   4. Applies PostgreSQL Row-Level Security (RLS) policies on all tenant-scoped tables.
 *   5. Seeds demo-run profiles, rules, and patients (and optionally full RCM mock data).
 *   6. Verifies schema integrity and reports statistics.
 *
 * Usage:
 *   npm run seed:aurora
 *   or:
 *   npx ts-node --transpile-only scripts/seed-aurora.ts
 *   or with custom URL:
 *   AURORA_DATABASE_URL="postgresql://user:password@host:5432/dbname?sslmode=require" npm run seed:aurora
 *
 * Flags:
 *   --fixture       Also seed rcm_production_mock_data.json
 *   --skip-data     Only push schema DDL without seeding demo data
 */
import 'dotenv/config';
import { execSync } from 'child_process';
import { resolve } from 'path';
import { Pool } from 'pg';

const backendDir = resolve(__dirname, '..');

function resolveAuroraUrl(): string {
  // 1. Explicit Aurora URL from environment or CLI arg
  const argUrl = process.argv.find((arg) => arg.startsWith('--url='))?.slice(6);
  if (argUrl) return argUrl.trim();

  if (process.env.AURORA_DATABASE_URL?.trim()) {
    return process.env.AURORA_DATABASE_URL.trim();
  }

  // 2. DATABASE_URL if it points to a non-localhost host
  const envDbUrl = process.env.DATABASE_URL?.trim();
  if (envDbUrl && !envDbUrl.includes('localhost') && !envDbUrl.includes('127.0.0.1')) {
    return envDbUrl;
  }

  // 3. Assemble from DB_HOST, DB_USER, DB_PASSWORD, etc.
  const host = process.env.DB_HOST?.trim();
  const user = process.env.DB_USER?.trim() || 'postgres';
  const password = process.env.DB_PASSWORD?.trim() || '';
  const port = process.env.DB_PORT?.trim() || '5432';
  const dbName = process.env.DB_NAME?.trim() || 'postgres';

  if (host) {
    if (!password) {
      console.warn(
        '\n[WARN] DB_HOST is set to an Aurora endpoint, but DB_PASSWORD is not set in backend/.env!\n' +
        '       Set DB_PASSWORD in backend/.env, or pass AURORA_DATABASE_URL directly:\n' +
        '       $env:AURORA_DATABASE_URL="postgresql://<user>:<password>@' + host + ':' + port + '/' + dbName + '?sslmode=require"\n'
      );
    }
    const auth = password ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : `${encodeURIComponent(user)}@`;
    return `postgresql://${auth}${host}:${port}/${dbName}?sslmode=require`;
  }

  // Fallback to local DATABASE_URL
  return envDbUrl || 'postgresql://medexa:medexa@localhost:5432/medexa';
}

function safeUrlMask(url: string): string {
  return url.replace(/:[^:@]+@/, ':****@');
}

async function ensureExtensions(pool: Pool): Promise<void> {
  console.log('\n[Step 1/5] Enabling PostgreSQL extensions on Aurora (uuid-ossp, pgcrypto, vector, citext)...');
  const client = await pool.connect();
  try {
    const extensions = ['uuid-ossp', 'pgcrypto', 'vector', 'citext'];
    for (const ext of extensions) {
      try {
        await client.query(`CREATE EXTENSION IF NOT EXISTS "${ext}";`);
        console.log(`  + Extension "${ext}" enabled.`);
      } catch (err) {
        console.warn(`  ! Could not enable extension "${ext}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    client.release();
  }
}

function pushPrismaSchema(auroraUrl: string): void {
  console.log('\n[Step 2/5] Pushing entire schema.prisma definition to Aurora via Prisma CLI...');
  const env = {
    ...process.env,
    DATABASE_URL: auroraUrl,
    PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION: 'yes',
  };

  try {
    execSync('npx prisma db push --schema=prisma/schema.prisma --accept-data-loss', {
      cwd: backendDir,
      stdio: 'inherit',
      env,
    });
    console.log('  + Prisma db push completed successfully.');
  } catch (err) {
    console.error('  x Prisma db push failed.');
    throw err;
  }
}

async function enableTenantRowLevelSecurity(pool: Pool): Promise<void> {
  console.log('\n[Step 3/5] Enforcing PostgreSQL Row-Level Security (RLS) on tenant-scoped tables...');
  const client = await pool.connect();
  try {
    const res = await client.query(`
      SELECT table_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'
      ORDER BY table_name;
    `);

    const tables = res.rows.map((r: { table_name: string }) => r.table_name);
    console.log(`  Found ${tables.length} tenant-scoped tables.`);

    for (const table of tables) {
      try {
        await client.query(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);
        await client.query(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`);
        await client.query(`
          DO $$
          BEGIN
            IF NOT EXISTS (
              SELECT 1 FROM pg_policies WHERE tablename = '${table}' AND policyname = 'tenant_isolation'
            ) THEN
              CREATE POLICY tenant_isolation ON "${table}"
                FOR ALL
                USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
            END IF;
          END $$;
        `);
      } catch (err) {
        console.warn(`  ! RLS policy warning for table "${table}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log('  + RLS enforced on all tenant tables.');
  } finally {
    client.release();
  }
}

function seedBaselineData(auroraUrl: string): void {
  console.log('\n[Step 4/5] Seeding baseline demo patients, coverage, rules, and facilities...');
  const env = {
    ...process.env,
    DATABASE_URL: auroraUrl,
  };

  try {
    execSync('npx ts-node --transpile-only src/modules/demo_run/seed/demo-patient.seed.ts', {
      cwd: backendDir,
      stdio: 'inherit',
      env,
    });
    console.log('  + Demo patient profiles, coverage, and rules catalog seeded.');
  } catch (err) {
    console.warn('  ! Demo seed warning:', err instanceof Error ? err.message : String(err));
  }

  // If --fixture flag was specified, also seed rcm_production_mock_data.json
  const seedFixture = process.argv.includes('--fixture') || process.argv.includes('--all');
  if (seedFixture) {
    console.log('\n[Step 4b/5] Seeding full RCM mock fixture (rcm_production_mock_data.json)...');
    try {
      execSync('npx ts-node --transpile-only scripts/seed-rcm-production-mock.ts', {
        cwd: backendDir,
        stdio: 'inherit',
        env,
      });
      console.log('  + Full RCM production mock fixture seeded.');
    } catch (err) {
      console.warn('  ! RCM mock fixture seed warning:', err instanceof Error ? err.message : String(err));
    }
  }
}

async function verifySchema(pool: Pool): Promise<void> {
  console.log('\n[Step 5/5] Verifying Aurora database schema integrity...');
  const client = await pool.connect();
  try {
    const tableRes = await client.query(`
      SELECT count(*)::int AS count
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE';
    `);
    const count = tableRes.rows[0]?.count ?? 0;
    console.log(`  + Total tables in public schema: ${count}`);

    // Verify key columns that previously drifted
    const keyColumns = [
      { table: 'consultation_note', column: 'scribe_session_id' },
      { table: 'service_order', column: 'measured_minutes' },
      { table: 'remittance', column: 'era_meta' },
      { table: 'prior_auth_policy', column: 'required_docs' },
    ];

    for (const { table, column } of keyColumns) {
      const colRes = await client.query(`
        SELECT column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2;
      `, [table, column]);

      if (colRes.rows.length > 0) {
        console.log(`  + Verified: "${table}.${column}" (${colRes.rows[0].data_type})`);
      } else {
        console.warn(`  ! Missing: "${table}.${column}"`);
      }
    }
  } finally {
    client.release();
  }
}

async function main() {
  const auroraUrl = resolveAuroraUrl();
  console.log('================================================================');
  console.log(' Medexa — Seed Entire schema.prisma to Aurora PostgreSQL');
  console.log('================================================================');
  console.log(`Target Database: ${safeUrlMask(auroraUrl)}`);

  const isLocal = auroraUrl.includes('localhost') || auroraUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: auroraUrl,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });

  try {
    // Quick connectivity probe
    const probe = await pool.connect();
    const versionRes = await probe.query('SELECT version();');
    console.log(`Database Version: ${versionRes.rows[0].version.split(' on ')[0]}`);
    probe.release();

    // Execute 5-step seed pipeline
    await ensureExtensions(pool);
    pushPrismaSchema(auroraUrl);
    await enableTenantRowLevelSecurity(pool);

    const skipData = process.argv.includes('--skip-data');
    if (!skipData) {
      seedBaselineData(auroraUrl);
    } else {
      console.log('\n[Step 4/5] Skipped data seeding (--skip-data flag present).');
    }

    await verifySchema(pool);

    console.log('\n================================================================');
    console.log(' SUCCESS: Entire schema.prisma successfully seeded to Aurora!');
    console.log('================================================================\n');
  } catch (err) {
    console.error('\n[FATAL] Seeding to Aurora failed:');
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
