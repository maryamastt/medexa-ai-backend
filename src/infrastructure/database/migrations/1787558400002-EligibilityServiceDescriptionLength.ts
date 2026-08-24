import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aligns legacy Django-created columns with the 600-character Eligibility
 * contract already used by the Visit DTO, TypeORM entities, and fresh schema.
 */
export class EligibilityServiceDescriptionLength1787558400002 implements MigrationInterface {
  name = 'EligibilityServiceDescriptionLength1787558400002';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE visit ALTER COLUMN service_description TYPE varchar(600)`,
    );
    await queryRunner.query(
      `ALTER TABLE eligibility_check ALTER COLUMN service_description TYPE varchar(600)`,
    );
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Deliberately no-op: narrowing could destroy valid service descriptions.
  }
}
