import 'dotenv/config';
import { Pool } from 'pg';

const TENANT = 'ac946e7c-2d90-4443-941a-4c7f45258bc4';
const USER_SUB = 'test-dev-user';
const ROLE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0001';
const USER_ROLE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001';
const SCOPES = [
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'visits:write',
  'notes:read',
];

const FACILITY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const FACILITY_CODE = 'DHA-F-0001009';
const FACILITY_NAME = 'FE Demo Clinic';

async function main(): Promise<void> {
  const url =
    process.env.DATABASE_URL ??
    'postgresql://medexa:medexa@localhost:5432/medexa';
  const pool = new Pool({ connectionString: url });

  try {
    await pool.query(
      `INSERT INTO role (id, key, name, description, scopes, is_system)
       VALUES ($1::uuid, 'FE_CHECKIN', 'FE Check-in', 'WP-167/169 check-in permissions', $2::jsonb, true)
       ON CONFLICT (id) DO UPDATE SET scopes = EXCLUDED.scopes`,
      [ROLE_ID, JSON.stringify(SCOPES)],
    );

    const user = await pool.query<{ id: string }>(
      'SELECT id::text FROM app_user WHERE cognito_sub = $1 LIMIT 1',
      [USER_SUB],
    );
    if (!user.rows[0]) {
      throw new Error('app_user test-dev-user not found — run npm run seed first');
    }

    await pool.query(
      `INSERT INTO user_role (id, tenant_id, user_id, role_id, assigned_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, NOW())
       ON CONFLICT DO NOTHING`,
      [USER_ROLE_ID, TENANT, user.rows[0].id, ROLE_ID],
    );

    await pool.query(
      `INSERT INTO facility (id, tenant_id, code, name, active, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, true, NOW(), NOW())
       ON CONFLICT (tenant_id, code) DO UPDATE SET
         name = EXCLUDED.name,
         active = EXCLUDED.active,
         updated_at = NOW()`,
      [FACILITY_ID, TENANT, FACILITY_CODE, FACILITY_NAME],
    );

    process.stdout.write(`Permissions granted to ${USER_SUB}\n`);
    process.stdout.write(`Facility ready: ${FACILITY_CODE} (${FACILITY_NAME})\n`);
  } finally {
    await pool.end();
  }
}

void main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
