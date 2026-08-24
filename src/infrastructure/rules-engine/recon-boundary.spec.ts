import { readFileSync } from 'fs';
import { join } from 'path';

describe('reconciliation Group K boundary', () => {
  it('does not import the rules engine for ERA line status', () => {
    const dir = join(__dirname, '../../modules/reconciliation/services');
    for (const file of [
      'reconciliation-agent.ts',
      'line-matching.service.ts',
      'line-classification.service.ts',
      'rollup.service.ts',
    ]) {
      const src = readFileSync(join(dir, file), 'utf8');
      expect(src).not.toMatch(/rules-engine|RulesEvaluator|evaluateRules/);
    }
  });
});
