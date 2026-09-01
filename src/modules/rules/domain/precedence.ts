/**
 * Cross-layer precedence resolution — finding H2.
 *
 * ── Why this is a domain module and not a helper in `rule-enums.ts` ─────────
 * `rule-enums.ts` is a vocabulary file: it is imported by controllers, DTO
 * mappers, and the HTTP edge. Decision logic living there is reachable from
 * every layer of the app, which is how the previous resolver came to be called
 * through an inline `require()` (a static import from `preauth/domain` into a
 * constants file that itself imports nothing was fine — the `require` was
 * cargo-culted, and it defeated type-checking on the result). Precedence is a
 * *rule* about how registers relate, so it belongs beside `criterion.ts` in the
 * rules domain, where both `preauth` and `rules-engine` can import it without a
 * cycle.
 *
 * ── The ordering ───────────────────────────────────────────────────────────
 * HLD: L2 (DHA / NABIDH regulatory) takes precedence over L1 (Medexa business
 * rules), and L3 (AI-learned) never silently overrides either.
 *
 *     Regulatory  ⊳  MedexaBusiness  ⊳  Learned
 *
 * ── What precedence does and does not mean ─────────────────────────────────
 * Precedence is often misread as "the highest-precedence layer's outcome is the
 * answer." That is unsafe with this vocabulary. Consider L2 Pass + L1 Fail:
 * L2 passing does not mean the DHA register *permits* the service, it means no
 * DHA rule fired. Reading L2's Pass as governing would release an order that a
 * Medexa rule blocks. So:
 *
 *   · Severity is monotone — `overallOutcome` is the worst outcome across
 *     layers. Blocked-by-default (SOW): only the absence of any objection
 *     releases. A higher layer's silence cannot lift a lower layer's block.
 *   · Precedence selects the *authority*, not the verdict. When more than one
 *     layer objects at the governing severity, `governing` is the most
 *     authoritative of them. That is what the reason code, the citation, and
 *     the payer-facing explanation are drawn from: you cite the DHA rule, not
 *     the house rule, when both fire.
 *
 * This is the substantive difference from `combineOutcomes`, which is a
 * commutative fold and therefore cannot tell you *who decided*. `combineOutcomes`
 * remains correct **within** a layer, where all rules have equal standing.
 *
 * ── Exemption is deliberately not modelled ─────────────────────────────────
 * A true override — "the DHA register explicitly exempts this, ignore L1" —
 * cannot be expressed in a three-valued Pass/Warning/Fail vocabulary, because
 * Pass conflates "permitted" with "not addressed". Encoding it would require an
 * `EXEMPT` outcome plus subject identity on each finding (so we could tell that
 * the exemption and the block concern the same obligation). Nothing in the
 * corpus carries that today, so this module does not pretend to detect it. The
 * gap is recorded here rather than papered over with a heuristic.
 */
import { RuleLayer, RuleLayerOutcome } from '../constants/rule-enums';

/** Most authoritative first. Index = rank; lower rank wins. */
export const LAYER_PRECEDENCE: readonly RuleLayer[] = Object.freeze([
  RuleLayer.REGULATORY,
  RuleLayer.MEDEXA_BUSINESS,
  RuleLayer.LEARNED,
]);

/**
 * Unknown layers sort last rather than first. A register nobody has ranked must
 * not silently outrank the DHA corpus — failing towards "least authority" is the
 * safe direction for an unrecognised value.
 */
export function layerRank(layer: string): number {
  const index = LAYER_PRECEDENCE.indexOf(layer as RuleLayer);
  return index === -1 ? LAYER_PRECEDENCE.length : index;
}

const SEVERITY: Readonly<Record<string, number>> = Object.freeze({
  [RuleLayerOutcome.PASS]: 0,
  [RuleLayerOutcome.WARNING]: 1,
  [RuleLayerOutcome.FAIL]: 2,
});

/** Unrecognised outcomes are treated as the most severe, never as Pass. */
function severityOf(outcome: string): number {
  return SEVERITY[outcome] ?? SEVERITY[RuleLayerOutcome.FAIL];
}

export interface LayerFinding {
  layer: string;
  outcome: RuleLayerOutcome;
}

export type PrecedenceConflictKind = 'LEARNED_CANNOT_BLOCK';

export interface PrecedenceConflict {
  kind: PrecedenceConflictKind;
  layer: string;
  /** Outcome the layer asked for. */
  claimed: RuleLayerOutcome;
  /** Outcome it was granted after precedence was applied. */
  granted: RuleLayerOutcome;
  reason: string;
}

export interface PrecedenceResolution {
  /** The layer whose citation and reason code govern. Null when everything passed. */
  governing: LayerFinding | null;
  /** Other layers that objected, most authoritative first. */
  dominated: LayerFinding[];
  /** Cases a human must adjudicate. Empty on the ordinary block path. */
  conflicts: PrecedenceConflict[];
  /** Worst severity across layers, after L3 demotion. */
  overallOutcome: RuleLayerOutcome;
  /** True when a learned rule wanted to block and was demoted to advisory. */
  learnedDemoted: boolean;
  /**
   * True when the governing objection rests on a layer that could not fully
   * evaluate (Warning). Callers may report lower confidence; it is not an
   * escalation on its own, because the objection itself is still valid.
   */
  governingIsUncertain: boolean;
}

/**
 * Fold the findings of one layer into a single outcome. Worst-wins is the right
 * algebra *here* — within a layer every rule has equal standing, so the fold
 * must be commutative and associative.
 */
function foldByLayer(findings: readonly LayerFinding[]): Map<string, RuleLayerOutcome> {
  const folded = new Map<string, RuleLayerOutcome>();
  for (const finding of findings) {
    const current = folded.get(finding.layer);
    if (current === undefined || severityOf(finding.outcome) > severityOf(current)) {
      folded.set(finding.layer, finding.outcome);
    }
  }
  return folded;
}

/**
 * Resolve findings from several registers into one governed outcome.
 *
 * Complexity is O(n + k log k) for n findings over k ≤ 4 layers: a linear fold
 * followed by a sort of the folded layers. The previous implementation sorted
 * the raw finding list and then ran a nested pass over its own partitions,
 * which was O(n²) in the number of rule hits — with a full DHA corpus that is
 * the hot path of every assessment.
 */
export function resolvePrecedence(findings: readonly LayerFinding[]): PrecedenceResolution {
  const folded = foldByLayer(findings);
  const conflicts: PrecedenceConflict[] = [];
  let learnedDemoted = false;

  /*
    L3 demotion, applied before anything else reads the outcomes.

    The HLD is explicit that a learned rule never silently overrides L1 or L2.
    A learned Fail is therefore not a block on its own authority: it is
    downgraded to advisory and surfaced as a conflict for a human. Demoting
    rather than dropping it keeps the signal — the case still cannot go out as
    clean — while denying an unpromoted statistical rule the power to deny care.
    Promotion of a learned rule to blocking authority happens through the
    Under review → Active transition, which requires PREAUTH_APPROVE.
  */
  const learned = folded.get(RuleLayer.LEARNED);
  if (learned === RuleLayerOutcome.FAIL) {
    folded.set(RuleLayer.LEARNED, RuleLayerOutcome.WARNING);
    learnedDemoted = true;
    conflicts.push({
      kind: 'LEARNED_CANNOT_BLOCK',
      layer: RuleLayer.LEARNED,
      claimed: RuleLayerOutcome.FAIL,
      granted: RuleLayerOutcome.WARNING,
      reason:
        'A learned (L3) rule cannot block on its own authority; downgraded to advisory pending human review',
    });
  }

  const active: LayerFinding[] = [...folded.entries()]
    .filter(([, outcome]) => outcome !== RuleLayerOutcome.PASS)
    .map(([layer, outcome]) => ({ layer, outcome }))
    .sort((a, b) => layerRank(a.layer) - layerRank(b.layer));

  if (active.length === 0) {
    return {
      governing: null,
      dominated: [],
      conflicts,
      overallOutcome: RuleLayerOutcome.PASS,
      learnedDemoted,
      governingIsUncertain: false,
    };
  }

  // Severity is monotone: the worst objection sets the outcome regardless of
  // which register raised it. A higher layer's silence is not permission.
  const overallOutcome = active.reduce<RuleLayerOutcome>(
    (worst, finding) => (severityOf(finding.outcome) > severityOf(worst) ? finding.outcome : worst),
    RuleLayerOutcome.PASS,
  );

  // Precedence picks the authority *among the layers that set that severity*.
  // `active` is already sorted most-authoritative-first, so the first match is
  // the governing one. Deterministic: no bare `find` over an unordered set.
  const governing = active.find((finding) => finding.outcome === overallOutcome) ?? active[0];
  const dominated = active.filter((finding) => finding !== governing);

  return {
    governing,
    dominated,
    conflicts,
    overallOutcome,
    learnedDemoted,
    governingIsUncertain: governing.outcome === RuleLayerOutcome.WARNING,
  };
}
