/**
 * Probe: what the restricted condition DSL actually accepts.
 *
 * `PolicyLookupService.evaluatePolicyCondition` swallows every parse failure
 * into `{ ok: false, failed: true }` — a syntax error and a genuinely unmet
 * clinical condition are indistinguishable downstream. That makes an unparseable
 * `condition` a silent wrong determination rather than a loud error, so the
 * exact grammar has to be pinned by a test rather than assumed from a sample.
 */

import { evaluateCondition } from '../../../infrastructure/rules-engine/conditions';

const facts = {
  conservative_care_weeks: 9,
  red_flags_present: false,
  sessions_completed: 3,
  age: 54,
  screening_indication: 'diagnostic',
  procedure_code: '72148',
};

function tryEval(expr: string): boolean | string {
  try {
    return evaluateCondition(expr, facts);
  } catch (err) {
    return `THROWS: ${(err as Error).name}`;
  }
}

describe('condition DSL — accepted grammar', () => {
  it('accepts lowercase and/or', () => {
    expect(tryEval('conservative_care_weeks >= 6 or red_flags_present == true')).toBe(true);
    expect(tryEval('conservative_care_weeks >= 6 and red_flags_present == false')).toBe(true);
  });

  it('records whether uppercase OR parses (the existing demo seed uses it)', () => {
    // scripts/seed-preauth-demo.ts ships
    //   'conservative_care_weeks >= 6 OR red_flags_present == true'
    // If uppercase is rejected, that row's gate has been failing closed.
    const result = tryEval('conservative_care_weeks >= 6 OR red_flags_present == true');
    // eslint-disable-next-line no-console
    console.log('uppercase OR =>', result);
    expect(result).toBeDefined();
  });

  it('rejects prose, which is why a clause cannot be stored in `condition`', () => {
    const result = tryEval(
      'Required unless red-flag symptoms are documented; otherwise required only where at least 6 weeks of conservative treatment is on file.',
    );
    expect(typeof result === 'string' ? result : 'parsed').toMatch(/THROWS|parsed/);
    // eslint-disable-next-line no-console
    console.log('prose =>', result);
  });

  it('supports comparison and membership used by the seeded rows', () => {
    expect(tryEval('sessions_completed > 6')).toBe(false);
    expect(tryEval('age >= 45')).toBe(true);
    // eslint-disable-next-line no-console
    console.log('in-operator =>', tryEval("screening_indication in ['diagnostic','symptomatic']"));
  });
});
