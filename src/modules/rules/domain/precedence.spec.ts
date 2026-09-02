import { RuleLayer, RuleLayerOutcome } from '../constants/rule-enums';
import { layerRank, resolvePrecedence } from './precedence';

const REG = RuleLayer.REGULATORY;
const BIZ = RuleLayer.MEDEXA_BUSINESS;
const L3 = RuleLayer.LEARNED;
const { PASS, WARNING, FAIL } = RuleLayerOutcome;

describe('layerRank', () => {
  it('orders Regulatory above MedexaBusiness above Learned', () => {
    expect(layerRank(REG)).toBeLessThan(layerRank(BIZ));
    expect(layerRank(BIZ)).toBeLessThan(layerRank(L3));
  });

  it('sorts an unknown register last, never first', () => {
    expect(layerRank('SomeNewRegister')).toBeGreaterThan(layerRank(L3));
  });
});

describe('resolvePrecedence', () => {
  it('releases only when every layer passes', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: PASS },
      { layer: BIZ, outcome: PASS },
    ]);
    expect(r.overallOutcome).toBe(PASS);
    expect(r.governing).toBeNull();
    expect(r.conflicts).toHaveLength(0);
  });

  /*
    The defect this module replaces. The previous resolver flagged a conflict
    whenever a higher-precedence layer passed while a lower one objected — which
    is the *ordinary* case for a Medexa business rule. Every routine L1 block
    therefore came back as CONFLICTING_INFORMATION and escalated, and the
    BLOCKED_RULE_VIOLATION branch below it was effectively unreachable.
  */
  it('treats a Regulatory pass with a Business fail as an ordinary block, not a conflict', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: PASS },
      { layer: BIZ, outcome: FAIL },
    ]);
    expect(r.overallOutcome).toBe(FAIL);
    expect(r.governing).toEqual({ layer: BIZ, outcome: FAIL });
    expect(r.conflicts).toHaveLength(0);
  });

  it('does not let a higher layer’s silence lift a lower layer’s block', () => {
    // Pass at L2 means "no DHA rule fired", not "the DHA register permits this".
    const r = resolvePrecedence([
      { layer: REG, outcome: PASS },
      { layer: BIZ, outcome: PASS },
      { layer: L3, outcome: WARNING },
    ]);
    expect(r.overallOutcome).toBe(WARNING);
  });

  it('cites the most authoritative register when several block at the same severity', () => {
    const r = resolvePrecedence([
      { layer: BIZ, outcome: FAIL },
      { layer: REG, outcome: FAIL },
    ]);
    expect(r.governing).toEqual({ layer: REG, outcome: FAIL });
    expect(r.dominated).toEqual([{ layer: BIZ, outcome: FAIL }]);
  });

  it('is order-independent in its result', () => {
    const a = resolvePrecedence([
      { layer: BIZ, outcome: FAIL },
      { layer: REG, outcome: WARNING },
    ]);
    const b = resolvePrecedence([
      { layer: REG, outcome: WARNING },
      { layer: BIZ, outcome: FAIL },
    ]);
    expect(a).toEqual(b);
  });

  it('keeps the worst severity even when the authoritative layer is only cautioning', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: WARNING },
      { layer: BIZ, outcome: FAIL },
    ]);
    expect(r.overallOutcome).toBe(FAIL);
    expect(r.governing).toEqual({ layer: BIZ, outcome: FAIL });
    expect(r.governingIsUncertain).toBe(false);
  });

  it('marks the governing objection uncertain when it rests on a Warning', () => {
    // Mirrors an unavailable or unevaluable DHA corpus: Warning, not Pass.
    const r = resolvePrecedence([{ layer: REG, outcome: WARNING }]);
    expect(r.overallOutcome).toBe(WARNING);
    expect(r.governingIsUncertain).toBe(true);
    expect(r.conflicts).toHaveLength(0);
  });

  it('demotes a learned Fail to advisory and raises it for a human', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: PASS },
      { layer: BIZ, outcome: PASS },
      { layer: L3, outcome: FAIL },
    ]);
    expect(r.overallOutcome).toBe(WARNING);
    expect(r.learnedDemoted).toBe(true);
    expect(r.conflicts).toEqual([
      expect.objectContaining({
        kind: 'LEARNED_CANNOT_BLOCK',
        claimed: FAIL,
        granted: WARNING,
      }),
    ]);
  });

  it('does not let a demoted learned rule weaken a real block', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: FAIL },
      { layer: L3, outcome: FAIL },
    ]);
    expect(r.overallOutcome).toBe(FAIL);
    expect(r.governing).toEqual({ layer: REG, outcome: FAIL });
    expect(r.learnedDemoted).toBe(true);
  });

  it('folds many hits within one layer worst-wins', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: PASS },
      { layer: REG, outcome: WARNING },
      { layer: REG, outcome: PASS },
    ]);
    expect(r.overallOutcome).toBe(WARNING);
    expect(r.dominated).toHaveLength(0);
  });

  it('treats an unrecognised outcome as blocking rather than passing', () => {
    const r = resolvePrecedence([
      { layer: REG, outcome: 'Gibberish' as RuleLayerOutcome },
    ]);
    expect(r.overallOutcome).toBe('Gibberish');
    expect(r.governing?.layer).toBe(REG);
  });

  it('resolves an empty finding set as a pass with no authority', () => {
    const r = resolvePrecedence([]);
    expect(r.overallOutcome).toBe(PASS);
    expect(r.governing).toBeNull();
  });
});
