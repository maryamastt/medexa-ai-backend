import { matchRules, needsEscalation, type MatchResult, type RuleMatch, type RuleSkip } from './matching';
import type { RuleContext } from './selectors';
import {
  CITATION_SOURCES,
  LAYER_OUTCOME,
  REGULATORY_CATEGORY,
  RULE_LAYER,
  ECLAIM_TX,
  toDateOnly,
  type BrvrRow,
  type ExecutableRule,
  type LayerOutcome,
  type RegulatoryRow,
  type RuleVersionSnap,
} from './types';

const SEVERITY: Record<string, number> = {
  [LAYER_OUTCOME.PASS]: 0,
  [LAYER_OUTCOME.WARNING]: 1,
  [LAYER_OUTCOME.FAIL]: 2,
};

export interface RuleCitation {
  source: string;
  code: string;
  outcome: string;
  text: string;
  ruleId: string | null;
  rulesetVersion: string;
}

export interface LayerResult {
  layer: string;
  outcome: string;
  citations: RuleCitation[];
  skipped: RuleSkip[];
  escalate: boolean;
}

export interface GroupKEvaluation {
  outcome: string;
  asOf: string;
  layers: LayerResult[];
}

export function combineOutcomes(outcomes: Iterable<string>): string {
  let worst: string = LAYER_OUTCOME.PASS;
  let worstScore = SEVERITY[LAYER_OUTCOME.PASS]!;
  let any = false;
  for (const outcome of outcomes) {
    any = true;
    const score = SEVERITY[outcome] ?? SEVERITY[LAYER_OUTCOME.FAIL]!;
    if (score > worstScore) {
      worst = outcome;
      worstScore = score;
    }
  }
  return any ? worst : LAYER_OUTCOME.PASS;
}

export interface EvaluationCatalog {
  executable: readonly ExecutableRule[];
  versions: readonly RuleVersionSnap[];
  regulatory: readonly RegulatoryRow[];
  brvr: readonly BrvrRow[];
}

export function effectiveVersions(
  versions: readonly RuleVersionSnap[],
  ruleIds: string[],
  asOf: string,
): Map<string, RuleVersionSnap> {
  const wanted = new Set(ruleIds);
  const latest = new Map<string, RuleVersionSnap>();
  const ranked = [...versions]
    .filter(
      (v) =>
        wanted.has(v.ruleId) &&
        v.effectiveDate <= asOf &&
        (v.effectiveTo == null || v.effectiveTo >= asOf),
    )
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId) || b.version - a.version);
  for (const version of ranked) {
    if (!latest.has(version.ruleId)) latest.set(version.ruleId, version);
  }
  return latest;
}

function citationSource(rule: ExecutableRule): string {
  if (rule.kind === 'admission') return CITATION_SOURCES.INPATIENT;
  return rule.source === 'Learned' ? CITATION_SOURCES.LEARNED : CITATION_SOURCES.MEDEXA;
}

function fallbackOutcome(rule: ExecutableRule): string {
  return rule.kind === 'admission' ? LAYER_OUTCOME.PASS : LAYER_OUTCOME.WARNING;
}

function buildCitation(match: RuleMatch, version: RuleVersionSnap | undefined): RuleCitation {
  if (!version) {
    return {
      source: citationSource(match.rule),
      code: match.rule.code,
      outcome: fallbackOutcome(match.rule),
      text: match.rule.handling,
      ruleId: match.rule.id,
      rulesetVersion: '',
    };
  }
  return {
    source: citationSource(match.rule),
    code: match.rule.code,
    outcome: version.outcome,
    text: version.text || match.rule.handling,
    ruleId: match.rule.id,
    rulesetVersion: version.rulesetVersion,
  };
}

function layerFromMatch(
  layer: string,
  result: MatchResult,
  versions: readonly RuleVersionSnap[],
  asOf: string,
): LayerResult {
  const ruleIds = result.matches.filter((m) => m.rule.kind === 'rule').map((m) => m.rule.id);
  const pinned = effectiveVersions(versions, ruleIds, asOf);
  const citations = result.matches.map((m) =>
    buildCitation(m, m.rule.kind === 'rule' ? pinned.get(m.rule.id) : undefined),
  );
  let outcome = combineOutcomes(citations.map((c) => c.outcome));
  if (result.skipped.length || needsEscalation(result)) {
    outcome = combineOutcomes([outcome, LAYER_OUTCOME.WARNING]);
  }
  return {
    layer,
    outcome,
    citations,
    skipped: result.skipped,
    escalate: needsEscalation(result),
  };
}

export function evaluateRules(
  catalog: EvaluationCatalog,
  context: RuleContext,
  options: {
    asOf?: Date | string;
    includeAdmission?: boolean;
    regulatoryCategories?: string[];
    brvrTransaction?: string;
  } = {},
): GroupKEvaluation {
  const asOf = toDateOnly(options.asOf ?? new Date());
  const business = layerFromMatch(
    RULE_LAYER.MEDEXA_BUSINESS,
    matchRules(catalog.executable, context, { includeAdmission: options.includeAdmission }),
    catalog.versions,
    asOf,
  );
  const categories = options.regulatoryCategories ?? [REGULATORY_CATEGORY.CLAIMS_PROCEDURE];
  const regulatory: LayerResult = {
    layer: RULE_LAYER.REGULATORY,
    outcome: LAYER_OUTCOME.PASS,
    skipped: [],
    escalate: false,
    citations: catalog.regulatory
      .filter((row) => categories.includes(row.category))
      .map((row) => ({
        source: CITATION_SOURCES.REGULATORY,
        code: row.key,
        outcome: LAYER_OUTCOME.PASS,
        text: row.shortLabel || row.summary,
        ruleId: null,
        rulesetVersion: '',
      })),
  };
  const tx = options.brvrTransaction ?? ECLAIM_TX.PRIOR_REQUEST;
  const brvr: LayerResult = {
    layer: RULE_LAYER.REGULATORY,
    outcome: LAYER_OUTCOME.PASS,
    skipped: [],
    escalate: false,
    citations: catalog.brvr
      .filter((row) => row.transactions.includes(tx))
      .map((row) => ({
        source: CITATION_SOURCES.BRVR,
        code: row.eclVrId,
        outcome: LAYER_OUTCOME.PASS,
        text: `${row.object}.${row.element}: ${row.rule}`,
        ruleId: null,
        rulesetVersion: '',
      })),
  };
  const layers = [business, regulatory, brvr];
  return {
    outcome: combineOutcomes(layers.map((l) => l.outcome)) as LayerOutcome,
    asOf,
    layers,
  };
}
