import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  CitationSource,
  RuleLayer,
  RuleLayerOutcome,
  RuleStatus,
} from '../../rules/constants/rule-enums';
import {
  evaluateCriterion,
  parseCriterion,
  Verdict,
  type CriterionTraceEntry,
} from '../../rules/domain/criterion';

export interface RegulatoryLayerHit {
  key: string;
  title: string;
  outcome: string;
  reason: string;
  category: string;
  /** ECL/DHA citation as printed in the register — the citable identity. */
  citation: string;
  source: CitationSource;
  /**
   * Effective date of the rule version that fired. HLD §7 lists this alongside
   * the rule id and ruleset version on the mandatory decision record; without it
   * a historical determination cannot be reproduced, because you cannot tell
   * which text of the rule was in force when it ran.
   */
  effectiveFrom: string | null;
  /** Which leaves fired. HLD §7: "inputs given · result · reason code". */
  trace: CriterionTraceEntry[];
  /** Facts the rule needed but did not get. Feeds the determination's `gap`. */
  missingFacts: string[];
}

export interface RegulatoryLayerResult {
  layer: string;
  outcome: string;
  hits: RegulatoryLayerHit[];
  /** Rows skipped because the corpus row itself is malformed. */
  corpusDefects: string[];
  /** True when a rule could not be evaluated for want of facts. */
  hasUnknown: boolean;
  rulesetVersion: string;
  evaluatedCount: number;
}

/**
 * WP-64 — DHA / NABIDH regulatory layer (L2).
 *
 * ── Finding C7 ────────────────────────────────────────────────────────────
 * Every row in the corpus was pushed as `outcome: PASS`, so the aggregate
 * `hasFail` test on the result was unreachable. L2 held precedence over L1 in
 * the HLD but could not exercise it, because it had no way to say no.
 *
 * What changed:
 *   · Rows carry an executable criterion, evaluated by `criterion.ts`. A
 *     satisfied *prohibition* now yields FAIL, and an unmet obligation yields
 *     WARNING or FAIL according to the row's declared severity.
 *   · UNKNOWN is distinct from PASS. A rule whose facts are missing reports
 *     `hasUnknown` so the determination can degrade to UnableToDetermine
 *     rather than releasing on absent data.
 *   · The query is scoped and filtered on status and effective date rather
 *     than loading the whole table per assessment (improvement 8), and
 *     `Retired` / `Under review` rows do not participate — as the SOW requires.
 */
@Injectable()
export class RegulatoryLayerService {
  private readonly logger = new Logger(RegulatoryLayerService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async evaluate(
    facts: Readonly<Record<string, unknown>>,
    options: { asOf?: Date; categories?: string[] } = {},
  ): Promise<RegulatoryLayerResult> {
    const asOf = options.asOf ?? new Date();

    if (!this.prisma?.enabled) {
      // No corpus available. This is NOT a pass — an unavailable compliance
      // layer is an unknown one, and the caller must treat it as such.
      return {
        layer: RuleLayer.REGULATORY,
        outcome: RuleLayerOutcome.WARNING,
        hits: [],
        corpusDefects: [],
        hasUnknown: true,
        rulesetVersion: 'unavailable',
        evaluatedCount: 0,
      };
    }

    const rows = await this.loadApplicableRules(asOf, options.categories);

    const hits: RegulatoryLayerHit[] = [];
    const corpusDefects: string[] = [];
    let hasUnknown = false;

    for (const row of rows) {
      const criterion = row.criteria == null ? null : parseCriterion(row.criteria);
      if (row.criteria != null && !criterion) {
        // Malformed row: record it and skip. Deliberately not a silent pass —
        // a compliance rule nobody can evaluate is an operational defect.
        corpusDefects.push(row.key);
        this.logger.warn(`Regulatory rule ${row.key} has unparseable criteria; skipped`);
        continue;
      }

      const { verdict, trace, missingFacts } = evaluateCriterion(criterion, facts);
      const polarity = normalisePolarity(row.polarity);
      const severity = normaliseSeverity(row.severity);

      if (verdict === Verdict.UNKNOWN) {
        hasUnknown = true;
        hits.push({
          ...identity(row),
          outcome: RuleLayerOutcome.WARNING,
          reason:
            `Cannot evaluate ${row.key}: missing ${missingFacts.join(', ') || 'facts'}`,
          trace,
          missingFacts,
        });
        continue;
      }

      /*
        Polarity is explicit rather than inferred. Finding H6 showed what
        happens when a single boolean has to mean both "this triggers a
        requirement" and "this exempts from one": three acceptance cases
        inverted. Here PROHIBITION and OBLIGATION are separate arms.
      */
      const violated =
        polarity === 'PROHIBITION' ? verdict === Verdict.TRUE : verdict === Verdict.FALSE;

      if (!violated) {
        hits.push({
          ...identity(row),
          outcome: RuleLayerOutcome.PASS,
          reason: `${row.key} satisfied — ${row.citation}`,
          trace,
          missingFacts,
        });
        continue;
      }

      hits.push({
        ...identity(row),
        outcome:
          severity === 'BLOCKING' ? RuleLayerOutcome.FAIL : RuleLayerOutcome.WARNING,
        reason: `${row.title} — ${row.citation}`,
        trace,
        missingFacts,
      });
    }

    return {
      layer: RuleLayer.REGULATORY,
      outcome: aggregate(hits),
      hits,
      corpusDefects,
      hasUnknown,
      rulesetVersion: rulesetVersionOf(rows),
      evaluatedCount: rows.length,
    };
  }

  /**
   * Scoped, status-filtered, date-filtered, deterministically ordered.
   *
   * The previous query was `findMany({ orderBy: { key: 'asc' } })` — the whole
   * table, on every assessment, including retired rows. Four defects in one
   * line: unbounded work, retired rules participating, no effective-date
   * filtering, and no scoping.
   *
   * `prisma.raw` is correct here specifically because `regulatory_rule` is a
   * global register with no `tenant_id` and no row-level security policy — the
   * DHA corpus is the same for every tenant. Tenant-scoped tables must go
   * through `prisma.db`, which runs inside the transaction that sets the
   * `app.tenant_id` GUC the RLS policies read.
   *
   * `select` is explicit rather than implicit: `full_text` is the largest column
   * in the table and the evaluator never reads it, so fetching it on every
   * assessment is pure I/O waste.
   */
  private async loadApplicableRules(
    asOf: Date,
    categories?: string[],
  ): Promise<RegulatoryRuleRow[]> {
    const prisma = this.prisma!;
    return prisma.raw.regulatoryRule.findMany({
      where: {
        status: RuleStatus.ACTIVE,
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOf } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }] },
        ],
        ...(categories?.length ? { category: { in: categories } } : {}),
      },
      select: {
        key: true,
        title: true,
        category: true,
        citation: true,
        criteria: true,
        polarity: true,
        severity: true,
        effectiveFrom: true,
        updatedAt: true,
      },
      // Total order: severity first so blocking rules are reported first, then
      // key. Never a bare findFirst on an unordered set (finding H7).
      orderBy: [{ severity: 'asc' }, { key: 'asc' }],
    });
  }
}

/**
 * The projection this layer actually reads. Declared explicitly so the `select`
 * above and the loop below cannot drift apart, and so the six columns added by
 * the C7 migration are type-checked rather than reached through `as any` — the
 * cast is what let the layer compile while remaining inert.
 */
interface RegulatoryRuleRow {
  key: string;
  title: string;
  category: string;
  citation: string;
  criteria: unknown;
  polarity: string;
  severity: string;
  effectiveFrom: Date | null;
  updatedAt: Date;
}

function identity(row: {
  key: string;
  title: string;
  category: string;
  citation: string;
  effectiveFrom: Date | null;
}): Pick<
  RegulatoryLayerHit,
  'key' | 'title' | 'category' | 'citation' | 'source' | 'effectiveFrom'
> {
  return {
    key: row.key,
    title: row.title,
    category: row.category,
    citation: row.citation,
    source: CitationSource.REGULATORY,
    effectiveFrom: row.effectiveFrom ? row.effectiveFrom.toISOString() : null,
  };
}

/**
 * Worst-wins within a single layer. This is legitimate here — inside one layer
 * all rules have equal standing, so a commutative fold is the right algebra.
 * It is *across* layers that commutativity is wrong (finding H2), which is why
 * cross-layer resolution lives in `precedence.ts` instead.
 */
function aggregate(hits: RegulatoryLayerHit[]): RuleLayerOutcome {
  if (hits.some((h) => h.outcome === RuleLayerOutcome.FAIL)) return RuleLayerOutcome.FAIL;
  if (hits.some((h) => h.outcome === RuleLayerOutcome.WARNING)) return RuleLayerOutcome.WARNING;
  return RuleLayerOutcome.PASS;
}

function normalisePolarity(value: unknown): 'PROHIBITION' | 'OBLIGATION' {
  return String(value ?? 'OBLIGATION').toUpperCase() === 'PROHIBITION'
    ? 'PROHIBITION'
    : 'OBLIGATION';
}

function normaliseSeverity(value: unknown): 'BLOCKING' | 'ADVISORY' {
  return String(value ?? 'BLOCKING').toUpperCase() === 'ADVISORY' ? 'ADVISORY' : 'BLOCKING';
}

/**
 * Ruleset version = a content hash of the participating rows.
 *
 * HLD §7 requires the ruleset version on every decision record. Deriving it
 * from the rows themselves means it cannot drift from what actually ran, which
 * a manually-bumped version number always eventually does.
 */
function rulesetVersionOf(rows: Array<{ key: string; updatedAt: Date }>): string {
  if (!rows.length) return 'empty';
  let hash = 0x811c9dc5;
  for (const row of rows) {
    const token = `${row.key}@${row.updatedAt.getTime()}`;
    for (let i = 0; i < token.length; i += 1) {
      hash ^= token.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `reg-${rows.length}-${hash.toString(16)}`;
}
