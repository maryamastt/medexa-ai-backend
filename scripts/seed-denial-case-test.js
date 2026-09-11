require('dotenv').config();
const { Pool } = require('pg');

const DENIAL_ID = 'e77e7777-7777-4777-8777-777777777701';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const existing = await pool.query(
    `SELECT id::text FROM denial_case WHERE id = $1::uuid`,
    [DENIAL_ID],
  );
  if (existing.rows.length > 0) {
    console.log(JSON.stringify({ action: 'skipped', id: DENIAL_ID, reason: 'already exists' }));
    await pool.end();
    return;
  }

  await pool.query(
    `INSERT INTO denial_case (
      id, tenant_id, case_id, claim_id, payer_id, denial_code, root_cause,
      amount_aed, deadline_at, status, fwa_flag, created_by, updated_by,
      created_at, updated_at
    ) VALUES (
      $1::uuid,
      'ac946e7c-2d90-4443-941a-4c7f45258bc4'::uuid,
      '15463a8d-493f-48df-9879-65c79b86e335'::uuid,
      'CLM-1009',
      'da25b025-5d43-4b6f-aa62-ad1cb1496108'::uuid,
      'PRCE-002',
      'CODE',
      150.00,
      TIMESTAMPTZ '2026-09-11 12:00:00+00',
      'DRAFT',
      false,
      'appeals-agent-test',
      'appeals-agent-test',
      NOW(),
      NOW()
    )`,
    [DENIAL_ID],
  );

  console.log(JSON.stringify({ action: 'inserted', id: DENIAL_ID, table: 'denial_case' }));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
