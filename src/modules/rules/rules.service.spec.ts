import { RulesService } from './rules.service';
import { InMemoryRulesStore } from '../../infrastructure/rules-engine/catalog';
import { RulesEvaluator } from '../../infrastructure/rules-engine/rules.evaluator';
import { UnprocessableEntityException } from '@nestjs/common';

describe('RulesService authoring', () => {
  function setup() {
    const store = new InMemoryRulesStore();
    const evaluator = new RulesEvaluator(store);
    const sync = {
      persistRule: jest.fn(async () => undefined),
      persistVersion: jest.fn(async () => undefined),
      persistBrvr: jest.fn(async () => undefined),
      persistResolution: jest.fn(async () => undefined),
      persistDivergence: jest.fn(async () => undefined),
      persistLayerResults: jest.fn(async () => undefined),
    };
    const service = new RulesService(store, evaluator, sync as never);
    return { store, service };
  }

  it('publishes a Medexa rule with a version pin and evaluates it on service date', async () => {
    const { service } = setup();
    const published = await service.publish(
      {
        code: 'PA-MRI',
        workflowStep: 'preauth',
        handling: 'Require MRI',
        condition: 'age >= 65',
        payer: 'Daman',
        outcome: 'Warning',
      },
      'tenant-a',
      'author',
    );
    expect(published.created).toBe(true);
    expect(published.rule.status).toBe('Active');
    expect(published.version.rulesetVersion).toBe('PA-MRI.v1');
    const result = await service.evaluate(
      {
        workflowStep: 'Pre-Authorization',
        payer: 'Daman',
        asOf: '2026-08-01',
        facts: { age: 70 },
      },
      'tenant-a',
    );
    expect(result.asOf).toBe('2026-08-01');
    expect(result.citations.some((c) => c.code === 'PA-MRI')).toBe(true);
  });

  it('rejects BRVR as an authored source', async () => {
    const { service } = setup();
    await expect(
      service.publish(
        { code: 'ECL-VR-017', workflowStep: 'Eligibility', handling: 'x', source: 'BRVR' },
        null,
        'author',
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('does not overwrite official BRVR rows on re-import', async () => {
    const { service } = setup();
    await service.importBrvr({
      entries: [
        {
          eclVrId: 'ECL-VR-017',
          object: 'Diagnosis',
          element: 'Type',
          rule: 'official',
          transactions: ['Claim.Submission'],
          local: false,
        },
      ],
    });
    const second = await service.importBrvr({
      entries: [
        {
          eclVrId: 'ECL-VR-017',
          object: 'Diagnosis',
          element: 'Type',
          rule: 'tampered',
          transactions: ['Claim.Submission'],
          local: false,
        },
      ],
    });
    expect(second.skippedOfficial).toBe(1);
    expect(service.listBrvr()[0]?.rule).toBe('official');
  });
});
