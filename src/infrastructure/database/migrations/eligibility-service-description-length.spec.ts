import { QueryRunner } from 'typeorm';
import { EligibilityServiceDescriptionLength1787558400002 } from './1787558400002-EligibilityServiceDescriptionLength';

describe('Eligibility service-description length migration', () => {
  it('widens only the Visit and Eligibility service-description columns', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const runner = { query } as unknown as QueryRunner;

    await new EligibilityServiceDescriptionLength1787558400002().up(runner);

    expect(query.mock.calls).toEqual([
      ['ALTER TABLE visit ALTER COLUMN service_description TYPE varchar(600)'],
      ['ALTER TABLE eligibility_check ALTER COLUMN service_description TYPE varchar(600)'],
    ]);
  });
});
