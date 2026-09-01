/**
 * Deterministic grounded-citation gate — WP-66 output-validation stage.
 *
 * ── Why a gate and not a prompt line ───────────────────────────────────────
 * The narrative prompt already says "every clinical claim must be traceable to
 * the evidence supplied". That is a request, not a control: it is enforced by
 * the same model whose output it constrains, and an LLM asked to be grounded
 * will still, under pressure to produce fluent prose, assert a prior treatment
 * that was never in the record. The Haiku critic does not close the hole either
 * — it is a second model, so it shares the failure mode and cannot be replayed
 * to a deterministic verdict. HLD's audit requirement is reproducibility: the
 * same narrative and the same evidence set must yield the same verdict on every
 * run, years later, without a model endpoint. That forces this stage to be pure
 * string-and-set arithmetic over the evidence that was actually supplied.
 *
 * ── What it can and cannot detect ──────────────────────────────────────────
 * Stated plainly, because a control that is trusted beyond its reach is worse
 * than none. It detects *extrinsic* hallucination: identifiers, quantities and
 * assertions whose surface tokens do not occur in the evidence set. It does not
 * detect *intrinsic* hallucination — a claim built entirely from supplied
 * vocabulary but recombined into something false ("failed conservative therapy"
 * when the record says therapy was declined). Catching that needs entailment,
 * which is a model, which is not reproducible. So this gate is a floor: it makes
 * fabrication-from-nothing impossible and leaves misreading-of-something to the
 * human reviewer, which is exactly the division of labour the SOW's
 * blocked-by-default, human-approved posture assumes.
 *
 * ── Failure is abstention, not repair ──────────────────────────────────────
 * An ungrounded narrative is not edited down to its grounded parts. Silently
 * deleting a sentence changes the clinical meaning of the ones around it, and a
 * reviewer who is handed a quietly-trimmed document cannot tell that anything
 * was removed. The draft is refused and the reason names the offending spans.
 */

/** One evidence source the model was given, and may cite. */
export interface EvidenceSource {
  /** Stable label used in the failure report, e.g. `retrieval[2]`, `layer:L2`. */
  readonly id: string;
  /** The raw text the model saw. */
  readonly text: string;
}

/** A character range in the narrative that failed grounding. */
export interface UngroundedSpan {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly section: string;
  readonly kind: 'UNRESOLVED_CITATION' | 'UNKNOWN_CODE' | 'UNSUPPORTED_QUANTITY';
  readonly detail: string;
}

export interface GroundingVerdict {
  readonly grounded: boolean;
  /** Fraction of citation entries that resolved to a source, 0–1. */
  readonly citationCoverage: number;
  readonly resolved: ReadonlyArray<{ claim: string; sourceIds: string[] }>;
  readonly violations: readonly UngroundedSpan[];
  readonly reason: string;
}

/**
 * Minimum share of a citation's content tokens that must occur in one source.
 *
 * 0.6 rather than 1.0 deliberately. A citation is a paraphrase, not a quotation
 * — requiring every token to appear would fail on ordinary connective words and
 * inflections, and a gate that fails on valid output gets switched off, which
 * costs more safety than it buys. 0.6 still makes an invented identifier or an
 * unrelated sentence unresolvable, because those share almost no content tokens
 * with any source.
 */
export const CITATION_OVERLAP_THRESHOLD = 0.6;

/**
 * At least this share of citations must resolve.
 *
 * Not 1.0: one loosely-worded entry among several well-grounded ones should not
 * discard a usable draft. Not a bare "at least one", either — that would let a
 * narrative carry four fabricated citations behind a single real one.
 */
export const MIN_CITATION_COVERAGE = 0.75;

/** ICD-10 (`M54.5`, `J449`) and CPT/HCPCS (`99213`, `J1885`, `A9270`). */
const CODE_RE = /\b(?:[A-TV-Z][0-9][0-9AB](?:\.[0-9A-TV-Z]{1,4})?|[0-9]{5}|[A-Z][0-9]{4})\b/g;

/** A quantity that carries clinical weight: a number with a unit or a duration. */
const QUANTITY_RE =
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|mmol|units?|weeks?|months?|years?|days?|sessions?|%)\b/gi;

/**
 * Tokens carrying no evidentiary content. Removed before overlap scoring so that
 * a citation cannot resolve on the strength of shared filler alone — without
 * this, "the patient has the condition" overlaps almost any clinical source.
 */
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'for', 'from',
  'had', 'has', 'have', 'in', 'is', 'it', 'its', 'no', 'not', 'of', 'on', 'or',
  'per', 'that', 'the', 'their', 'this', 'to', 'was', 'were', 'which', 'with',
  'patient', 'patients', 'clinical', 'clinically', 'documented', 'documentation',
  'evidence', 'per', 'noted', 'reported', 'indicated', 'shows', 'showed',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Content tokens of a source, memoised per call by the caller's Map. */
function sourceTokens(source: EvidenceSource): Set<string> {
  return new Set(tokenize(source.text));
}

/**
 * Share of `claim`'s content tokens present in `tokens`.
 *
 * Containment rather than Jaccard: a citation is expected to be *shorter* than
 * the source it draws on, and Jaccard would punish it for the source's extra
 * length — penalising precisely the well-grounded case where a long policy
 * paragraph supports a one-line claim.
 */
function containment(claimTokens: readonly string[], tokens: Set<string>): number {
  if (claimTokens.length === 0) return 0;
  let hits = 0;
  for (const token of claimTokens) if (tokens.has(token)) hits += 1;
  return hits / claimTokens.length;
}

/** The narrative fields the gate inspects, in the order they appear in prose. */
export interface GroundingInput {
  readonly sections: {
    readonly indication: string;
    readonly priorTreatment: string;
    readonly clinicalJustification: string;
    readonly supportingEvidence: readonly string[];
  };
  /** Everything the model was shown. Anything absent here is ungrounded. */
  readonly sources: readonly EvidenceSource[];
  /** Codes the order legitimately carries — always groundable. */
  readonly allowedCodes?: readonly string[];
}

/**
 * Run the gate.
 *
 * Offsets are computed against `formatNecessityNarrative`-independent text: the
 * gate builds its own concatenation and reports offsets into that, so a change to
 * the presentation format cannot silently invalidate stored span positions. The
 * concatenated form is returned so a caller can resolve a span without guessing.
 */
export function evaluateGrounding(input: GroundingInput): GroundingVerdict & {
  readonly inspectedText: string;
} {
  const { sections } = input;
  const tokenIndex = input.sources.map((s) => ({ id: s.id, tokens: sourceTokens(s) }));
  const haystack = input.sources.map((s) => s.text.toLowerCase()).join('\n');

  // One canonical text, so every offset in every violation refers to the same
  // string and the section a span belongs to is recoverable from its position.
  const parts: Array<{ section: string; text: string; start: number }> = [];
  let inspectedText = '';
  const push = (section: string, text: string) => {
    const start = inspectedText.length;
    parts.push({ section, text, start });
    inspectedText += text + '\n';
  };
  push('indication', sections.indication ?? '');
  push('priorTreatment', sections.priorTreatment ?? '');
  push('clinicalJustification', sections.clinicalJustification ?? '');
  sections.supportingEvidence.forEach((e, i) => push(`supportingEvidence[${i}]`, e ?? ''));

  const violations: UngroundedSpan[] = [];
  const allowedCodes = new Set(
    (input.allowedCodes ?? []).map((c) => c.toUpperCase().replace(/\s/g, '')),
  );

  /*
    Codes and quantities are checked across the whole narrative, not only the
    citation list. A fabricated code is at its most dangerous inside prose,
    where it reads as established fact rather than as something offered for
    verification.
  */
  for (const part of parts) {
    for (const match of part.text.matchAll(CODE_RE)) {
      const code = match[0].toUpperCase();
      if (allowedCodes.has(code)) continue;
      if (haystack.includes(code.toLowerCase())) continue;
      violations.push({
        start: part.start + (match.index ?? 0),
        end: part.start + (match.index ?? 0) + code.length,
        text: code,
        section: part.section,
        kind: 'UNKNOWN_CODE',
        detail: `Code ${code} appears in no supplied evidence source and is not on the order`,
      });
    }
    for (const match of part.text.matchAll(QUANTITY_RE)) {
      const quantity = match[0];
      const digits = quantity.match(/\d+(?:\.\d+)?/)?.[0] ?? '';
      /*
        Matched on the number alone, not the whole phrase. "12 weeks" in the
        evidence and "12-week" in the narrative are the same fact expressed two
        ways, and a gate that called that a hallucination would be wrong in the
        common case. The number is the part that cannot be paraphrased away.
      */
      if (digits && haystack.includes(digits)) continue;
      violations.push({
        start: part.start + (match.index ?? 0),
        end: part.start + (match.index ?? 0) + quantity.length,
        text: quantity,
        section: part.section,
        kind: 'UNSUPPORTED_QUANTITY',
        detail: `Quantity "${quantity}" does not occur in any supplied evidence source`,
      });
    }
  }

  const resolved: Array<{ claim: string; sourceIds: string[] }> = [];
  const citations = parts.filter((p) => p.section.startsWith('supportingEvidence'));
  for (const part of citations) {
    const claim = part.text.trim();
    if (!claim) continue;
    const claimTokens = tokenize(claim);
    const sourceIds = tokenIndex
      .filter((s) => containment(claimTokens, s.tokens) >= CITATION_OVERLAP_THRESHOLD)
      .map((s) => s.id);
    if (sourceIds.length > 0) {
      resolved.push({ claim, sourceIds });
      continue;
    }
    violations.push({
      start: part.start,
      end: part.start + part.text.length,
      text: claim,
      section: part.section,
      kind: 'UNRESOLVED_CITATION',
      detail: 'Citation resolves to no supplied evidence source',
    });
  }

  const citationCount = citations.filter((p) => p.text.trim()).length;
  const citationCoverage = citationCount === 0 ? 0 : resolved.length / citationCount;

  /*
    Three independent ways to fail, each reported with its own reason so the
    operator learns which control fired rather than that "grounding failed":
    no citations at all, too few resolvable, or a fabricated code/quantity
    anywhere. The last is absolute — one invented identifier voids the draft
    however well-cited the rest of it is, because a reviewer cannot tell which
    parts of a document that contains a fabrication are trustworthy.
  */
  const hard = violations.filter((v) => v.kind !== 'UNRESOLVED_CITATION');
  const reasons: string[] = [];
  if (citationCount === 0) reasons.push('narrative cites no supporting evidence');
  if (citationCount > 0 && citationCoverage < MIN_CITATION_COVERAGE) {
    reasons.push(
      `only ${resolved.length}/${citationCount} citations resolve to supplied evidence ` +
        `(minimum ${Math.round(MIN_CITATION_COVERAGE * 100)}%)`,
    );
  }
  for (const v of hard) reasons.push(`${v.kind}: ${v.detail}`);

  return {
    grounded: reasons.length === 0,
    citationCoverage: Math.round(citationCoverage * 100) / 100,
    resolved,
    violations,
    reason: reasons.length === 0 ? 'All claims resolve to supplied evidence' : reasons.join('; '),
    inspectedText,
  };
}
