/**
 * Local dev only: wipe public schema, apply Prisma migrations, seed RCM mock fixture.
 *
 *   npm run db:reset-local
 *
 * Refuses non-localhost DATABASE_URL.
 */
import 'dotenv/config';
import { execSync } from 'child_process';
import { resolve } from 'path';
import { Pool } from 'pg';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';

function assertLocalhost(url: string): void {
  const local = url.includes('localhost') || url.includes('127.0.0.1');
  if (!local) {
    console.error(
      'Refusing reset: DATABASE_URL must point at localhost (local dev only).',
    );
    process.exit(1);
  }
}

async function dropAllPublicObjects(
  client: import('pg').PoolClient,
): Promise<void> {
  console.log('Dropping all public tables, types, and sequences...');
  await client.query(`
    DO $$ DECLARE r RECORD;
    BEGIN
      FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
        EXECUTE 'DROP TABLE IF EXISTS public.' || quote_ident(r.tablename) || ' CASCADE';
      END LOOP;
      FOR r IN (
        SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'public'
      ) LOOP
        EXECUTE 'DROP SEQUENCE IF EXISTS public.' || quote_ident(r.sequence_name) || ' CASCADE';
      END LOOP;
      FOR r IN (
        SELECT t.typname
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typtype = 'e'
      ) LOOP
        EXECUTE 'DROP TYPE IF EXISTS public.' || quote_ident(r.typname) || ' CASCADE';
      END LOOP;
    END $$;
  `);
  console.log('Public objects dropped.');
}

function poolOptsForUrl(): { ssl?: { rejectUnauthorized: boolean }; max: number } {
  const useSsl =
    !databaseUrl.includes('localhost') &&
    !databaseUrl.includes('127.0.0.1') &&
    !databaseUrl.includes('sslmode=disable');
  return {
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    max: 1,
  };
}

async function ensurePgvectorExtension(): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, ...poolOptsForUrl() });
  const client = await pool.connect();
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS vector');
    console.log('pgvector extension enabled.');
  } catch (err) {
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}\n\n` +
        'RagEmbedding needs pgvector. Use the project Postgres image:\n' +
        '  cd backend && docker compose up -d postgres\n' +
        '  $env:DATABASE_URL="postgresql://medexa:medexa@localhost:5432/medexa"\n' +
        'Or install pgvector on your local PostgreSQL server.',
    );
  } finally {
    client.release();
    await pool.end();
  }
}

async function wipePublicSchema(): Promise<void> {
  const poolOpts = poolOptsForUrl();

  const pool = new Pool({ connectionString: databaseUrl, ...poolOpts });
  const client = await pool.connect();
  let poolClosed = false;
  try {
    console.log('Dropping public schema (all tables)...');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT ALL ON SCHEMA public TO PUBLIC');
    try {
      await client.query('GRANT ALL ON SCHEMA public TO medexa');
    } catch {
      // role may differ on some installs
    }
    console.log('Public schema cleared.');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/owner of schema public/i.test(msg)) {
      throw err;
    }
    console.warn('Cannot DROP SCHEMA public — dropping tables individually...');
    try {
      await dropAllPublicObjects(client);
      return;
    } catch (dropErr) {
      console.warn(
        `Table drop failed: ${dropErr instanceof Error ? dropErr.message : String(dropErr)}`,
      );
    }
    console.warn('Trying DROP DATABASE (same user, postgres maintenance DB)...');
    client.release();
    await pool.end();
    poolClosed = true;
    await recreateDatabaseAsAdmin(databaseUrl, poolOpts);
    return;
  } finally {
    if (!poolClosed) {
      client.release();
      await pool.end();
    }
  }
}

async function recreateDatabaseAsAdmin(
  targetUrl: string,
  poolOpts: { ssl?: { rejectUnauthorized: boolean }; max: number },
): Promise<void> {
  const parsed = new URL(targetUrl.replace(/^postgresql:/, 'http:'));
  const dbName = parsed.pathname.replace(/^\//, '') || 'medexa';
  const adminUrl =
    process.env.POSTGRES_ADMIN_URL ??
    `postgresql://${parsed.username}:${parsed.password}@${parsed.hostname}:${parsed.port || '5432'}/postgres`;

  console.log(
    `Admin connection: ${adminUrl.replace(/:[^:@/]+@/, ':***@')} (set POSTGRES_ADMIN_URL if this fails)`,
  );
  const admin = new Pool({ connectionString: adminUrl, ...poolOpts });
  const client = await admin.connect();
  try {
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await client.query(`DROP DATABASE IF EXISTS "${dbName.replace(/"/g, '""')}"`);
    await client.query(
      `CREATE DATABASE "${dbName.replace(/"/g, '""')}" OWNER "${(parsed.username || 'medexa').replace(/"/g, '""')}"`,
    );
    console.log(`Database "${dbName}" recreated.`);
  } catch (err) {
    throw new Error(
      `${err instanceof Error ? err.message : String(err)}\n\n` +
        'Fix options:\n' +
        '  1. pgAdmin → connect as superuser → Query: DROP DATABASE medexa; CREATE DATABASE medexa OWNER medexa;\n' +
        '  2. Set POSTGRES_ADMIN_URL to your real superuser (not postgres unless you know that password):\n' +
        '     $env:POSTGRES_ADMIN_URL="postgresql://YOUR_USER:YOUR_PASSWORD@localhost:5432/postgres"\n' +
        '  3. Then re-run: npm run db:reset-local',
    );
  } finally {
    client.release();
    await admin.end();
  }
}

function run(cmd: string): void {
  console.log(`> ${cmd}`);
  execSync(cmd, {
    stdio: 'inherit',
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}

async function main(): Promise<void> {
  assertLocalhost(databaseUrl);
  console.log(`Target: ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`);
  await wipePublicSchema();
  await ensurePgvectorExtension();
  // Migrations are incremental only (no full baseline) — db push creates schema.prisma on empty DB.
  run('npx prisma db push --accept-data-loss');
  run('npx prisma generate');
  run('npm run seed:rcm-mock');
  console.log('Done. Open Prisma Studio: npx prisma studio');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
