/**
 * WP-62 — the seeded policy table against the SOW §3.3 acceptance table.
 *
 * `policy-lookup.conformance.spec.ts` proves the *resolver* behaves: given rows,
 * it picks the right one. It does that over hand-built fixtures, so it stayed
 * green for months while the database held no policy rows at all and every real
 * determination fell through to `UnableToDetermine`.
 *
 * This file tests the other half — that the rows we actually ship satisfy the
 * contract. It runs against the exported seed data rather than a live database
 * so it costs nothing in CI and fails on the pull request that breaks a row,
 * not on the environment where someone later notices.
 */

import { evaluateCondition } from '../../../infrastructure/rules-engine/conditions';
import {
  PRIOR_AUTH_POLICY_ROWS,
  UNSEEDED_BY_DESIGN,
  OVERRIDE_PAYERS,
  type PriorAuthPolicyRow,
} from '../../../../prisma/seeds/prior-auth-policy.seed';

/** Mirrors PolicyLookupService precedence: payer-specific row, then default. */
function resolve(payer: string, serviceCode: string): PriorAuthPolicyRow | null {
  const candidates = PRIOR_AUTH_POLICY_ROWS.filter((r) => r.serviceCode === serviceCode);
  return (
    candidates.find((r) => r.payer === payer && payer !== '') ??
    candidates.find((r) => r.payer === '') ??
    null
  );
}

describe('WP-62 seed — the five-value vocabulary', () => {
  it('seeds the only releasing outcome, so a service can actually be released', () => {
    // Four of five outcomes hold the order. If NotRequired is absent from the
    // table, the release path is unreachable and the gate can only ever block.
    const releasing = PRIOR_AUTH_POLICY_ROWS.filter((r) => r.requirement === 'NotRequired');
    expect(releasing.length).toBeGreaterThan(0);
    for (const row of releasing) {
      expect(row.policyRef).toBe('DHA-OPV-01');
    }
  });

  it('resolves 99213 to NotRequired, not Required', () => {
    // The demo-run fixture seeds this row as `Required`, inverting the contract.
    // If that fixture is ever promoted into the canonical seed, this fails.
    const row = resolve('', '99213');
    expect(row?.requirement).toBe('NotRequired');
    expect(row?.policyRef).toBe('DHA-OPV-01');
  });

  it('leaves 95806 unseeded so it resolves to UnableToDetermine', () => {
    // The absence IS the assertion. Seeding a row here would delete the only
    // exercise of the honest-gap path.
    expect(resolve('', '95806')).toBeNull();
    expect(UNSEEDED_BY_DESIGN.some((r) => r.code === '95806')).toBe(true);
  });
});

describe('WP-62 seed — payer override precedence', () => {
  it('resolves a Daman CT abdomen to Daman PA-133, not the default row', () => {
    const row = resolve('DAMAN', '74177');
    expect(row?.policyRef).toBe('Daman PA-133');
    expect(row?.requiredDocs).toContain('Prior ultrasound report');
  });

  it('does not leak the Daman override to another payer', () => {
    const row = resolve('NEXTCARE', '74177');
    expect(row?.policyRef).toBe('PA-IMG-CT');
    expect(row?.requiredDocs).not.toContain('Prior ultrasound report');
  });

  it('lets the NEXTCARE override tighten a Conditional default into Required', () => {
    // The two rows carry *different requirements*. Folding them would produce
    // neither, which is the failure this pair exists to catch.
    expect(resolve('', '97110')?.requirement).toBe('Conditional');
    expect(resolve('NEXTCARE', '97110')?.requirement).toBe('Required');
    expect(resolve('NEXTCARE', '97110')?.policyRef).toBe('NEXTCARE PA-PT-01');
  });

  it('seeds a Payer record for every payer that publishes an override', () => {
    // Without one, PolicyLookupService falls back to a normalisation that
    // lowercases the code, and an override keyed 'DAMAN' silently never matches.
    const overridePayers = new Set(
      PRIOR_AUTH_POLICY_ROWS.filter((r) => r.payer !== '').map((r) => r.payer),
    );
    for (const payer of overridePayers) {
      expect(OVERRIDE_PAYERS.some((p) => p.payerCode === payer)).toBe(true);
    }
  });
});

describe('WP-62 seed — row integrity', () => {
  it('gives every Conditional row a gate expression, an effect and a clause', () => {
    // A Conditional with no clause is undecidable at the human gate: the
    // reviewer is told "it depends" and not what it depends on.
    for (const row of PRIOR_AUTH_POLICY_ROWS.filter((r) => r.requirement === 'Conditional')) {
      expect(row.condition && row.condition.trim().length).toBeGreaterThan(0);
      expect(row.conditionEffect).toBeDefined();
      expect(row.clause && row.clause.trim().length).toBeGreaterThan(0);
    }
  });

  it('parses every seeded condition in the restricted DSL', () => {
    // The guard that matters most in this file. evaluatePolicyCondition catches
    // parse failures and returns { ok: false, failed: true }, so a malformed
    // expression does not raise — it silently fails the gate and produces a
    // wrong determination. Prose reads fine in review and breaks in production;
    // uppercase `OR` (as scripts/seed-preauth-demo.ts ships) does the same.
    const facts: Record<string, unknown> = {
      red_flags_present: false,
      conservative_care_weeks: 0,
      sessions_completed: 0,
      screening_indication: 'routine',
      age: 50,
    };
    for (const row of PRIOR_AUTH_POLICY_ROWS) {
      if (!row.condition) continue;
      expect(() => evaluateCondition(row.condition!, facts)).not.toThrow();
    }
  });

  it('evaluates the 72148 clause the way the policy reads', () => {
    const expr = PRIOR_AUTH_POLICY_ROWS.find((r) => r.serviceCode === '72148')!.condition!;
    // Nine weeks of conservative care, no red flags: the pathway is satisfied.
    expect(
      evaluateCondition(expr, { conservative_care_weeks: 9, red_flags_present: false }),
    ).toBe(true);
    // Red flags present short-circuits the waiting period.
    expect(
      evaluateCondition(expr, { conservative_care_weeks: 0, red_flags_present: true }),
    ).toBe(true);
    // Neither: the gate fails, which is the whole point of a Conditional row.
    expect(
      evaluateCondition(expr, { conservative_care_weeks: 2, red_flags_present: false }),
    ).toBe(false);
  });

  it('leaves unconditional Required overrides without a condition', () => {
    // Daman PA-133 and NEXTCARE PA-PT-01 are unconditional. A condition on them
    // could only fail the gate while naming nothing actionable; their extra
    // expectation belongs in requiredDocs, which the missing-docs diff reads.
    for (const ref of ['Daman PA-133', 'NEXTCARE PA-PT-01']) {
      const row = PRIOR_AUTH_POLICY_ROWS.find((r) => r.policyRef === ref)!;
      expect(row.requirement).toBe('Required');
      expect(row.condition).toBeUndefined();
    }
  });

  it('gives every row a citable policyRef', () => {
    for (const row of PRIOR_AUTH_POLICY_ROWS) {
      expect(row.policyRef.trim().length).toBeGreaterThan(0);
    }
  });

  it('gives every holding row at least one required document', () => {
    // NotRequired releases, so it needs none. Anything that holds the service
    // must say what would move it forward, or the missing-docs list is empty
    // and the reviewer has no action to take.
    for (const row of PRIOR_AUTH_POLICY_ROWS.filter((r) => r.requirement !== 'NotRequired')) {
      expect(row.requiredDocs.length).toBeGreaterThan(0);
    }
  });

  it('holds at most one row per (payer, serviceCode)', () => {
    // Two active rows of equal specificity must surface a conflict at runtime;
    // the seed must never be the thing that creates one.
    const keys = PRIOR_AUTH_POLICY_ROWS.map((r) => `${r.payer}::${r.serviceCode}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
