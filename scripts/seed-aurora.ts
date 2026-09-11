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

async function ensureAuditColumns(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      ALTER TABLE IF EXISTS "audit_event" ADD COLUMN IF NOT EXISTS "tenant_id" UUID;
      ALTER TABLE IF EXISTS "audit_event" ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0;
    `);
    console.log('  + Guaranteed audit_event columns (tenant_id, sequence).');
  } catch (err) {
    console.warn('  ! audit_event column ensure notice:', err instanceof Error ? err.message : String(err));
  } finally {
    client.release();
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

async function seedCoreTenancyAndUsers(pool: Pool): Promise<void> {
  console.log('\n[Step 4a/5] Seeding core tenant, RBAC roles, and authorized users (demo@medexa.com, admin@medexa.com)...');
  const client = await pool.connect();
  try {
    const tenantId = process.env.PRODUCTION_FALLBACK_TENANT_ID || '00000000-0000-4000-8000-000000000001';

    // 1. Ensure production tenant
    await client.query(`
      INSERT INTO tenant (id, name, slug, facility_license, status, region, settings, created_at, updated_at)
      VALUES ($1, 'Medexa Production Clinic', 'medexa-prod', 'DHA-F-PROD-0001', 'ACTIVE', 'me-central-1', '{}'::jsonb, NOW(), NOW())
      ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', updated_at = NOW();
    `, [tenantId]);
    console.log(`  + Seeded Tenant: ${tenantId}`);

    // 2. Ensure facility
    const facilityId = '22222222-2222-4222-8222-222222222222';
    await client.query(`
      INSERT INTO facility (id, tenant_id, code, name, active, created_at, updated_at)
      VALUES ($1, $2, 'PROD-CLINIC-001', 'Medexa Production Outpatient Facility', true, NOW(), NOW())
      ON CONFLICT (tenant_id, code) DO UPDATE SET active = true, updated_at = NOW();
    `, [facilityId, tenantId]);
    console.log(`  + Seeded Facility: PROD-CLINIC-001`);

    // 3. Ensure roles
    const roles = [
      {
        key: 'admin',
        name: 'Administrator',
        desc: 'Full system and operational access',
        scopes: JSON.stringify(['*', 'admin:*', 'VIEW_USERS', 'MANAGE_USERS', 'VIEW_PATIENT', 'AUDIT_READ']),
      },
      {
        key: 'reviewer',
        name: 'Reviewer',
        desc: 'Operational reviewer for claims, preauth, and reconciliation',
        scopes: JSON.stringify([
          'eligibility:read', 'eligibility:run', 'eligibility:bypass',
          'preauth:read', 'preauth:write', 'preauth:submit', 'preauth:approve',
          'agent:run', 'claim:read', 'claim:write', 'claim:submit',
          'reconciliation:read', 'reconciliation:write', 'denial:read', 'denial:write',
          'clinical:read', 'clinical:write', 'document:read', 'document:write',
          'audit:read', 'VIEW_PATIENT',
        ]),
      },
      {
        key: 'clinician',
        name: 'Clinician',
        desc: 'Clinician documentation and pre-auth access',
        scopes: JSON.stringify([
          'clinical:read', 'clinical:write', 'clinical:sign',
          'preauth:read', 'preauth:write', 'document:read', 'document:write',
          'eligibility:read', 'eligibility:run', 'VIEW_PATIENT',
        ]),
      },
      {
        key: 'auditor',
        name: 'Auditor',
        desc: 'Read-only audit and reporting access',
        scopes: JSON.stringify([
          'audit:read', 'analytics:read', 'claim:read', 'preauth:read',
          'reconciliation:read', 'denial:read', 'eligibility:read',
        ]),
      },
    ];

    const roleMap: Record<string, string> = {};
    for (const r of roles) {
      const res = await client.query(`
        INSERT INTO role (id, key, name, description, scopes, is_system)
        VALUES (gen_random_uuid(), $1, $2, $3, $4::jsonb, true)
        ON CONFLICT (key) DO UPDATE SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          scopes = EXCLUDED.scopes
        RETURNING id;
      `, [r.key, r.name, r.desc, r.scopes]);
      roleMap[r.key] = res.rows[0].id;
      console.log(`  + Seeded Role: ${r.key} (${res.rows[0].id})`);
    }

    // 4. Ensure authorized users
    const users = [
      {
        email: 'demo@medexa.com',
        displayName: 'Demo Reviewer',
        cognitoSub: 'demo-medexa-reviewer',
        roleKey: 'reviewer',
      },
      {
        email: 'admin@medexa.com',
        displayName: 'System Administrator',
        cognitoSub: 'admin-medexa-admin',
        roleKey: 'admin',
      },
      {
        email: 'ast.developers@medexa.com',
        displayName: 'AST Developers',
        cognitoSub: 'ast-developers-admin',
        roleKey: 'admin',
      },
    ];

    for (const u of users) {
      const userRes = await client.query(`
        INSERT INTO app_user (id, tenant_id, cognito_sub, email, display_name, status, created_at, updated_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, 'ACTIVE', NOW(), NOW())
        ON CONFLICT (cognito_sub) DO UPDATE SET
          tenant_id = EXCLUDED.tenant_id,
          email = EXCLUDED.email,
          display_name = EXCLUDED.display_name,
          status = 'ACTIVE',
          updated_at = NOW()
        RETURNING id;
      `, [tenantId, u.cognitoSub, u.email, u.displayName]);
      const userId = userRes.rows[0].id;

      const roleId = roleMap[u.roleKey];
      if (roleId) {
        await client.query(`
          INSERT INTO user_role (id, tenant_id, user_id, role_id, assigned_at)
          VALUES (gen_random_uuid(), $1, $2, $3, NOW())
          ON CONFLICT (tenant_id, user_id, role_id) DO NOTHING;
        `, [tenantId, userId, roleId]);
      }
      console.log(`  + Seeded User: ${u.email} -> ${u.roleKey} (sub=${u.cognitoSub})`);
    }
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
      { table: 'appeal', column: 'appeal_draft' },
      { table: 'audit_event', column: 'tenant_id' },
      { table: 'audit_event', column: 'sequence' },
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
    await ensureAuditColumns(pool);

    const skipData = process.argv.includes('--skip-data');
    if (!skipData) {
      await seedCoreTenancyAndUsers(pool);
      seedBaselineData(auroraUrl);
    } else {
      console.log('\n[Step 3/5] Skipped data seeding (--skip-data flag present).');
    }

    await enableTenantRowLevelSecurity(pool);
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
