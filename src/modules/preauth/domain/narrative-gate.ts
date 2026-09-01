import type { PreauthDecisionCode } from '../constants/preauth-enums';

/**
 * Pure gate — Claude may draft the necessity narrative ONLY where the
 * deterministic path allows it, and only ever to *explain*. Big-4: the LLM never
 * decides the requirement.
 */
export interface NarrativeGateInput {
  decisionCode: PreauthDecisionCode | string;
  reviewStatus: string;
  submissionStatus: string;
  missingDocCount: number;
  needsEscalation: boolean;
  alreadyHasNarrative?: boolean;
}

/**
 * Why a draft is permitted, which is not the same question as whether the draft
 * may leave the building.
 *
 *  · `SUBMISSION`  — the deterministic path is clean; this text may accompany a
 *                    payer packet.
 *  · `EXPLANATION` — the case is blocked or incomplete; the narrative exists to
 *                    tell a human *what* is missing or *why* it is blocked.
 *
 * The H16 change (draft even when blocked) is right, but on its own it turned a
 * hard `allowed: false` into a bare `allowed: true`, which erases the difference
 * between those two. A caller that only reads `allowed` would happily attach an
 * "explaining why this is blocked" narrative to a submission. `submittable` is
 * the field the packet builder must consult.
 */
export type NarrativePurpose = 'SUBMISSION' | 'EXPLANATION';

export interface NarrativeGateResult {
  allowed: boolean;
  purpose: NarrativePurpose;
  /** True only when the narrative may accompany a payer submission. */
  submittable: boolean;
  reason: string;
}

const BLOCKED_CODES: ReadonlySet<string> = new Set([
  'BLOCKED_RULE_VIOLATION',
  'BLOCKED_MISSING_INFORMATION',
  'RULE_NOT_AVAILABLE',
  'CONFLICTING_INFORMATION',
]);

export function canDraftNecessityNarrative(
  input: NarrativeGateInput,
): NarrativeGateResult {
  /*
    Escalation is the one hard stop. An escalated case is one no machine may
    settle — including by narrating it. Drafting prose over an unresolved
    cross-layer conflict would put a fluent, plausible justification in front of
    the reviewer whose job is to decide the conflict, which is exactly the
    anchoring effect the human-in-the-loop requirement exists to prevent.
  */
  if (input.needsEscalation) {
    return {
      allowed: false,
      purpose: 'EXPLANATION',
      submittable: false,
      reason: 'Escalation required — resolve conflicts first',
    };
  }

  if (input.missingDocCount > 0) {
    return {
      allowed: true,
      purpose: 'EXPLANATION',
      submittable: false,
      reason: `Draft allowed to explain ${input.missingDocCount} missing document(s); not submittable`,
    };
  }

  if (BLOCKED_CODES.has(String(input.decisionCode))) {
    return {
      allowed: true,
      purpose: 'EXPLANATION',
      submittable: false,
      reason: `Draft allowed to explain the blockage (${input.decisionCode}); not submittable`,
    };
  }

  return {
    allowed: true,
    purpose: 'SUBMISSION',
    submittable: true,
    reason: input.alreadyHasNarrative
      ? 'Re-draft allowed (overwrites prior narrative)'
      : 'Deterministic path ready — draft allowed',
  };
}

/** Structured narrative schema the LLM must return (validated before persist). */
export interface NecessityNarrativeSections {
  indication: string;
  priorTreatment: string;
  clinicalJustification: string;
  supportingEvidence: string[];
}

export function parseNecessityNarrativeJson(
  text: string,
): { ok: true; sections: NecessityNarrativeSections } | { ok: false; error: string } | { ok: false; abstain: true } {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { ok: false, error: 'No JSON object in model output' };
  }
  try {
    const raw = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    
    if (raw.abstain === true) {
      return { ok: false, abstain: true };
    }

    const sections: NecessityNarrativeSections = {
      indication: String(raw.indication ?? '').trim(),
      priorTreatment: String(raw.priorTreatment ?? raw.prior_treatment ?? '').trim(),
      clinicalJustification: String(
        raw.clinicalJustification ?? raw.clinical_justification ?? '',
      ).trim(),
      supportingEvidence: Array.isArray(raw.supportingEvidence)
        ? raw.supportingEvidence.map(String)
        : Array.isArray(raw.supporting_evidence)
          ? (raw.supporting_evidence as unknown[]).map(String)
          : [],
    };
    if (!sections.indication || !sections.clinicalJustification) {
      return {
        ok: false,
        error: 'indication and clinicalJustification are required',
      };
    }
    return { ok: true, sections };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export function formatNecessityNarrative(
  sections: NecessityNarrativeSections,
): string {
  const evidence =
    sections.supportingEvidence.length > 0
      ? sections.supportingEvidence.map((e) => `- ${e}`).join('\n')
      : '- (none listed)';
  return [
    '## Indication',
    sections.indication,
    '',
    '## Prior treatment',
    sections.priorTreatment || '(not specified)',
    '',
    '## Clinical justification',
    sections.clinicalJustification,
    '',
    '## Supporting evidence',
    evidence,
  ].join('\n');
}
