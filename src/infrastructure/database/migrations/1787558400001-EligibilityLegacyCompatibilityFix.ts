import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Completes compatibility with a pre-existing Django eligibility_bypass table.
 * No data is rewritten; TypeORM's create-date DEFAULT now has a database value.
 */
export class EligibilityLegacyCompatibilityFix1787558400001 implements MigrationInterface {
  name = 'EligibilityLegacyCompatibilityFix1787558400001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE eligibility_bypass ALTER COLUMN bypassed_at SET DEFAULT now()`,
    );
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally no-op: retaining the safe timestamp default is non-destructive.
  }
}
