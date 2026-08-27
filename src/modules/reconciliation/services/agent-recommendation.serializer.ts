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
  const flags = (input.riskFlags ?? []).filter(Boolean);
  const action = input.recommendedAction?.trim();
  const topFactors = [
    ...(action ? [action] : []),
    ...flags,
    ...cited.slice(0, 3),
  ].slice(0, 3);

  const rec: AgentRecommendation = {
    decision: String(input.decision ?? 'OPEN'),
    confidence,
    explanation: String(input.explanation ?? ''),
    topFactors,
    rulesApplied: cited.map((id) => ({ id })),
    mode,
  };
  if (input.missingDocuments?.length) {
    rec.missingDocuments = [...input.missingDocuments];
  }
  return rec;
}
