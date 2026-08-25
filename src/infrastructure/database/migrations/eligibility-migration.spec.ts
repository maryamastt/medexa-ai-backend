import 'dotenv/config';
import { DataSource } from 'typeorm';
import { EligibilityVisitDomain1787558400000 } from './1787558400000-EligibilityVisitDomain';
import { EligibilityLegacyCompatibilityFix1787558400001 } from './1787558400001-EligibilityLegacyCompatibilityFix';
import { EligibilityServiceDescriptionLength1787558400002 } from './1787558400002-EligibilityServiceDescriptionLength';

const databaseTest = process.env.ELIGIBILITY_DB_TESTS === 'true' ? describe : describe.skip;

databaseTest('Eligibility PostgreSQL migration integration', () => {
  jest.setTimeout(30_000);

  it('creates the complete schema and constraints in a rolled-back isolated schema', async () => {
    const dataSource = new DataSource({ type: 'postgres', url: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL });
    await dataSource.initialize();
    const runner = dataSource.createQueryRunner();
    const schema = `eligibility_test_${process.pid}_${Date.now()}`;
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query(`CREATE SCHEMA "${schema}"`);
      await runner.query(`SET LOCAL search_path TO "${schema}", public`);
      await new EligibilityVisitDomain1787558400000().up(runner);
      await new EligibilityLegacyCompatibilityFix1787558400001().up(runner);
      await runner.query(`ALTER TABLE visit ALTER COLUMN service_description TYPE varchar(512)`);
      await runner.query(`ALTER TABLE eligibility_check ALTER COLUMN service_description TYPE varchar(512)`);
      await new EligibilityServiceDescriptionLength1787558400002().up(runner);
      const tables = await runner.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
        [schema],
      ) as Array<{ table_name: string }>;
      expect(tables.map((row) => row.table_name)).toEqual([
        'coverage', 'eligibility_benefit', 'eligibility_bypass', 'eligibility_candidate',
        'eligibility_check', 'eligibility_check_item', 'eligibility_review',
        'eligibility_routing_intent', 'facility', 'patient', 'payer', 'visit',
      ]);
      const indexes = await runner.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname IN
          ('uniq_current_eligibility_check_visit', 'uniq_open_eligibility_bypass_visit', 'uniq_eligibility_visit_idempotency')`,
        [schema],
      ) as Array<{ indexname: string; indexdef: string }>;
      expect(indexes).toHaveLength(3);
      expect(indexes.every((row) => row.indexdef.includes('UNIQUE INDEX'))).toBe(true);
      const visitDayIndex = await runner.query(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'visit_tenant_pat_dept_day'`,
        [schema],
      ) as Array<{ indexdef: string }>;
      expect(visitDayIndex).toHaveLength(1);
      expect(visitDayIndex[0].indexdef).not.toContain('UNIQUE INDEX');
      const serviceDescriptionColumns = await runner.query(
        `SELECT table_name, character_maximum_length FROM information_schema.columns
         WHERE table_schema = $1 AND column_name = 'service_description'
           AND table_name IN ('visit', 'eligibility_check')
         ORDER BY table_name`,
        [schema],
      ) as Array<{ table_name: string; character_maximum_length: number }>;
      expect(serviceDescriptionColumns).toEqual([
        { table_name: 'eligibility_check', character_maximum_length: 600 },
        { table_name: 'visit', character_maximum_length: 600 },
      ]);

      const [{ id: patientId }] = await runner.query(
        `INSERT INTO patient (tenant_id, emirates_id_enc, emirates_id_hash, full_name_enc)
         VALUES (gen_random_uuid(), decode('00', 'hex'), 'same-day-test', decode('00', 'hex')) RETURNING id`,
      ) as Array<{ id: string }>;
      const [{ tenant_id: tenantId }] = await runner.query(
        `SELECT tenant_id FROM patient WHERE id = $1`, [patientId],
      ) as Array<{ tenant_id: string }>;
      await runner.query(
        `INSERT INTO visit
          (tenant_id, patient_id, facility_id, department, department_key, visit_type,
           registered_on, checked_in_at, checked_in_by)
         VALUES
          ($1, $2, 'FAC', 'Radiology', 'radiology', 'SCHEDULED', CURRENT_DATE, now(), gen_random_uuid()),
          ($1, $2, 'FAC', 'Radiology', 'radiology', 'SCHEDULED', CURRENT_DATE, now(), gen_random_uuid())`,
        [tenantId, patientId],
      );
      const [{ count }] = await runner.query(
        `SELECT count(*)::int AS count FROM visit WHERE tenant_id = $1 AND patient_id = $2`,
        [tenantId, patientId],
      ) as Array<{ count: number }>;
      expect(count).toBe(2);
      const [{ column_default: bypassedAtDefault }] = await runner.query(
        `SELECT column_default FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'eligibility_bypass' AND column_name = 'bypassed_at'`,
        [schema],
      ) as Array<{ column_default: string | null }>;
      expect(bypassedAtDefault).toContain('now()');
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
      await dataSource.destroy();
    }
  });
});
