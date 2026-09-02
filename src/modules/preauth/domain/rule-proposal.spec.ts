import { RuleStatus } from '../../rules/constants/rule-enums';
import {
  PROPOSAL_MIN_EVIDENCE,
  PROPOSAL_STATUS,
  directionOf,
  proposalCode,
  proposalsFrom,
  shapeKey,
  type DivergenceObservation,
} from './rule-proposal';

/**
 * Divergence-driven rule proposals.
 *
 * Two properties carry the safety of this feature and are asserted directly: a
 * proposal is never Active, and a repeated pattern produces exactly one proposal
 * however many times it recurs. Everything else is about not proposing rules the
 * evidence does not support.
 */

function under(
  payer: string,
  procedureCode: string,
  humanDecision = 'REQUIRED',
): DivergenceObservation {
  return { payer, procedureCode, severity: 'UNDER_CALL', humanDecision };
}

function over(
  payer: string,
  procedureCode: string,
  humanDecision = 'NOT_REQUIRED',
): DivergenceObservation {
  return { payer, procedureCode, severity: 'OVER_CALL', humanDecision };
}

const MATCH: DivergenceObservation = {
  payer: 'DAMAN',
  procedureCode: '74177',
  severity: 'NONE',
  humanDecision: 'REQUIRED',
};

function repeat(o: DivergenceObservation, n: number): DivergenceObservation[] {
  return Array.from({ length: n }, () => o);
}

describe('a proposal is inert by construction', () => {
  it('is always written Under review, which the matcher does not load', () => {
    expect(PROPOSAL_STATUS).toBe(RuleStatus.UNDER_REVIEW);
    expect(PROPOSAL_STATUS).not.toBe(RuleStatus.ACTIVE);
  });

  it('says in its own provenance that it is unverified', () => {
    const [p] = proposalsFrom(repeat(under('DAMAN', '74177'), 3));
    expect(p.provenance).toContain('AGENT_PROPOSAL');
    expect(p.provenance).toContain('Not verified');
  });
});

describe('the evidence threshold', () => {
  it('raises nothing below the threshold', () => {
    for (let n = 0; n < PROPOSAL_MIN_EVIDENCE; n++) {
      expect(proposalsFrom(repeat(under('DAMAN', '74177'), n))).toEqual([]);
    }
  });

  it('raises exactly one proposal at the threshold', () => {
    const out = proposalsFrom(repeat(under('DAMAN', '74177'), PROPOSAL_MIN_EVIDENCE));
    expect(out).toHaveLength(1);
    expect(out[0].evidenceCount).toBe(PROPOSAL_MIN_EVIDENCE);
  });

  it('still raises one proposal, with a higher count, as the pattern recurs', () => {
    const out = proposalsFrom(repeat(under('DAMAN', '74177'), 12));
    expect(out).toHaveLength(1);
    expect(out[0].evidenceCount).toBe(12);
  });

  it('counts only divergences, not the matches sharing the same shape', () => {
    const out = proposalsFrom([...repeat(MATCH, 20), ...repeat(under('DAMAN', '74177'), 3)]);
    expect(out).toHaveLength(1);
    expect(out[0].evidenceCount).toBe(3);
  });
});

describe('shape is payer, procedure and direction together', () => {
  it('does not merge two procedures for one payer', () => {
    const out = proposalsFrom([
      ...repeat(under('DAMAN', '74177'), 2),
      ...repeat(under('DAMAN', '97110'), 2),
    ]);
    expect(out).toEqual([]);
  });

  it('does not merge two payers for one procedure', () => {
    const out = proposalsFrom([
      ...repeat(under('DAMAN', '74177'), 2),
      ...repeat(under('NEXTCARE', '74177'), 2),
    ]);
    expect(out).toEqual([]);
  });

  it('does not merge opposite directions, because they imply opposite rules', () => {
    const out = proposalsFrom([
      ...repeat(under('DAMAN', '74177'), 2),
      ...repeat(over('DAMAN', '74177'), 2),
    ]);
    expect(out).toEqual([]);
  });

  it('raises both directions separately when each has its own evidence', () => {
    const out = proposalsFrom([
      ...repeat(under('DAMAN', '74177'), 3),
      ...repeat(over('DAMAN', '97110'), 4),
    ]);
    expect(out).toHaveLength(2);
    // Strongest pattern first, so a reviewer reads the best-evidenced one first.
    expect(out[0].evidenceCount).toBe(4);
    expect(out[0].direction).toBe('OVER_CALL');
    expect(out[1].direction).toBe('UNDER_CALL');
  });

  it('treats casing and surrounding space as the same shape', () => {
    const out = proposalsFrom([
      under('daman', '74177'),
      under('DAMAN ', ' 74177'),
      under('Daman', '74177'),
    ]);
    expect(out).toHaveLength(1);
    expect(shapeKey('daman', '74177', 'UNDER_CALL')).toBe(
      shapeKey(' DAMAN ', ' 74177 ', 'UNDER_CALL'),
    );
  });
});

describe('what does not imply a rule', () => {
  it('ignores agreements', () => {
    expect(proposalsFrom(repeat(MATCH, 50))).toEqual([]);
  });

  it('ignores disagreements between two cautious answers', () => {
    // OTHER: neither side released anything, so nothing was got wrong that a rule
    // would fix — only two ways of routing to a human.
    expect(directionOf('OTHER')).toBeNull();
    expect(directionOf('NONE')).toBeNull();
    const other = repeat(
      { payer: 'DAMAN', procedureCode: '74177', severity: 'OTHER', humanDecision: 'CONDITIONAL' },
      10,
    );
    expect(proposalsFrom(other)).toEqual([]);
  });

  it('ignores observations with no payer or no procedure, rather than inventing one', () => {
    expect(proposalsFrom(repeat(under('', '74177'), 10))).toEqual([]);
    expect(proposalsFrom(repeat(under('DAMAN', ''), 10))).toEqual([]);
    expect(proposalsFrom(repeat(under('DAMAN', '   '), 10))).toEqual([]);
  });

  it('proposes no condition, because the divergences do not evidence one', () => {
    const [p] = proposalsFrom(repeat(under('DAMAN', '74177'), 3));
    expect(p.condition).toBe('');
  });
});

describe('the proposed requirement is what the humans actually applied', () => {
  it('takes the label reviewers used', () => {
    const [p] = proposalsFrom(repeat(under('DAMAN', '74177', 'CONDITIONAL'), 3));
    expect(p.proposedRequirement).toBe('CONDITIONAL');
    expect(p.handling).toContain('CONDITIONAL');
  });

  it('takes the majority when reviewers disagreed among themselves', () => {
    const [p] = proposalsFrom([
      under('DAMAN', '74177', 'REQUIRED'),
      under('DAMAN', '74177', 'REQUIRED'),
      under('DAMAN', '74177', 'REQUIRED'),
      under('DAMAN', '74177', 'CONDITIONAL'),
    ]);
    expect(p.proposedRequirement).toBe('REQUIRED');
    // The minority is not hidden — the count still reflects all four.
    expect(p.evidenceCount).toBe(4);
  });
});

describe('the code is the deduplication mechanism', () => {
  it('is a deterministic function of the shape', () => {
    expect(proposalCode('DAMAN', '74177', 'UNDER_CALL')).toBe(
      proposalCode('daman', ' 74177 ', 'UNDER_CALL'),
    );
  });

  it('distinguishes direction, so the two never collide on the unique constraint', () => {
    expect(proposalCode('DAMAN', '74177', 'UNDER_CALL')).not.toBe(
      proposalCode('DAMAN', '74177', 'OVER_CALL'),
    );
  });

  it('is safe for a code column: uppercase, digits and dashes only', () => {
    const code = proposalCode('Al Buhaira / National', 'HC-9.9', 'UNDER_CALL');
    expect(code).toMatch(/^[A-Z0-9-]+$/);
    expect(code.length).toBeLessThanOrEqual(128);
  });

  it('never produces an empty segment when a value degenerates to punctuation', () => {
    expect(proposalCode('///', '---', 'OVER_CALL')).toBe('PREAUTH-PROP-UNKNOWN-UNKNOWN-NOREQ');
  });
});
