import { AgentMode } from '../enums';

/** Spec §4.8 AgentRecommendation — reviewer-facing shape. */
export interface AgentRecommendation {
  decision: string;
  /** 0–100 (Spec); agent internals may use 0–1. */
  confidence: number;
  explanation: string;
  topFactors: string[];
  rulesApplied: Array<{ id: string; outcome?: string }>;
  mode: AgentMode;
  missingDocuments?: string[];
  aiProvenance?: { model?: string; deidentified?: boolean };
  /** True when Assist mode blocks silent Accept (confidence below floor). */
  requiresReview?: boolean;
}

const DECISION_MAP: Record<string, string> = {
  MATCHED: 'RECONCILED',
  RECONCILED: 'RECONCILED',
  UNDERPAID: 'OPEN_VARIANCE',
  SHORT_PAID: 'OPEN_VARIANCE',
  UNMATCHED: 'INVESTIGATE',
  OPEN: 'OPEN_VARIANCE',
  BLOCKED: 'OPEN',
  INVESTIGATE: 'INVESTIGATE',
  OPEN_VARIANCE: 'OPEN_VARIANCE',
};

function mapDecisionLabel(input: {
  decision?: string | null;
  recommendedAction?: string | null;
}): string {
  const action = String(input.recommendedAction ?? '').toLowerCase();
  if (action.includes('investigate')) return 'INVESTIGATE';
  if (action.includes('variance') || action.includes('flag')) return 'OPEN_VARIANCE';
  if (action.includes('post') || action.includes('matched')) return 'RECONCILED';

  const raw = String(input.decision ?? '').trim().toUpperCase();
  if (DECISION_MAP[raw]) return DECISION_MAP[raw]!;
  return raw || 'OPEN_VARIANCE';
}

/**
 * Map reconciliation agent / entity fields → Spec AgentRecommendation.
 * confidence: 0–1 → 0–100; citedRuleIds → rulesApplied[].id.
 */
export function toAgentRecommendation(input: {
  decision?: string | null;
  confidence?: number | null;
  explanation?: string | null;
  recommendedAction?: string | null;
  citedRuleIds?: string[] | null;
  riskFlags?: string[] | null;
  mode?: AgentMode | string | null;
  missingDocuments?: string[] | null;
  lineOutcomes?: Array<{ id: string; outcome: string }> | null;
  aiProvenance?: { model?: string; deidentified?: boolean };
  requiresReview?: boolean;
}): AgentRecommendation {
  const confRaw = Number(input.confidence ?? 0);
  const confidence =
    confRaw <= 1 && confRaw >= 0
      ? Math.round(confRaw * 10000) / 100
      : Math.round(Math.min(100, Math.max(0, confRaw)) * 100) / 100;

  const modeRaw = String(input.mode ?? AgentMode.SHADOW).toUpperCase();
  const mode =
    modeRaw === AgentMode.AUTONOMOUS
      ? AgentMode.AUTONOMOUS
      : modeRaw === AgentMode.ASSIST
        ? AgentMode.ASSIST
        : AgentMode.SHADOW;

  const cited = input.citedRuleIds ?? [];
  const outcomeByRule = new Map(
    (input.lineOutcomes ?? []).map((l) => [l.id, l.outcome]),
  );
  const flags = (input.riskFlags ?? []).filter(Boolean);
  const action = input.recommendedAction?.trim();
  const topFactors = [
    ...(action ? [action] : []),
    ...flags,
    ...cited.slice(0, 3),
  ].slice(0, 3);

  const rec: AgentRecommendation = {
    decision: mapDecisionLabel(input),
    confidence,
    explanation: String(input.explanation ?? ''),
    topFactors,
    rulesApplied: cited.map((id) => ({
      id,
      outcome: outcomeByRule.get(id),
    })),
    mode,
  };
  if (input.missingDocuments?.length) {
    rec.missingDocuments = [...input.missingDocuments];
  }
  if (input.aiProvenance) {
    rec.aiProvenance = input.aiProvenance;
  }
  if (input.requiresReview) {
    rec.requiresReview = true;
  }
  return rec;
}

/** Assist Accept blocked below this confidence (Spec §4.8 intent). */
export const ASSIST_CONFIDENCE_FLOOR = 70;
