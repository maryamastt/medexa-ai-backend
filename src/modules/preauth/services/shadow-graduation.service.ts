import { Injectable, Logger, Optional } from '@nestjs/common';
import { makeDomainEvent } from '../../../common/contracts/domain-events';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { AgentMode, narrowest } from '../constants/agent-mode';
import {
  agentDecisionFromRequirement,
  classifyDivergence,
  computeRollingAccuracy,
  evaluateGraduation,
  isShadowDivergence,
  normalizeDecisionLabel,
  parseAgentMode,
} from '../domain/shadow-graduation';
import {
  DRIFT_WINDOW,
  assessDrift,
  type WindowOutcome,
} from '../domain/drift';
import { rankOf } from '../constants/agent-mode';
import {
  PROPOSAL_STATUS,
  proposalsFrom,
  type DivergenceObservation,
  type ProposalCandidate,
} from '../domain/rule-proposal';

/**
 * WP-66 — record shadow comparisons and maintain the per-(agent × payer)
 * graduation cell.
 *
 * The cell is the *only* source of an agent's authority: `PreauthAgent` reads
 * its earned mode from here and narrows it by whatever the caller requested, so
 * trust is something the agent accumulates by being right rather than something
 * a request body asserts. Divergences are classified before they are folded in,
 * because an under-call (agent released, human would have held) is a materially
 * more expensive error than its mirror and must not be averaged away.
 */
@Injectable()
export class ShadowGraduationService {
  private readonly logger = new Logger(ShadowGraduationService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async recordComparison(input: {
    tenantId: string;
    caseId: string;
    humanDecision: string;
    agentDecision: string;
    payer: string;
    agentId?: string;
    procedureCode?: string | null;
  }) {
    if (!this.prisma?.enabled) {
      return { persisted: false, isDivergence: false, severity: 'NONE' as const, graduation: null };
    }

    const human = normalizeDecisionLabel(input.humanDecision);
    const agent = normalizeDecisionLabel(input.agentDecision);
    const diverged = isShadowDivergence(human, agent);
    const severity = classifyDivergence(human, agent);
    const agentId = input.agentId ?? 'preauth';

    const comparison = await this.prisma.db.shadowComparison.create({
      data: {
        tenantId: input.tenantId,
        caseId: input.caseId,
        humanDecision: human,
        agentDecision: agent,
        isDivergence: diverged,
        // Denormalised so the drift window is one indexed read. Without these the
        // rows cannot be scoped to the cell whose authority they justify.
        payer: input.payer,
        agentId,
        // Attribution for divergence grouping; null simply excludes the row from
        // every (payer × procedure) pattern rather than guessing at one.
        procedureCode: input.procedureCode?.trim() || null,
        detectedAt: new Date(),
      },
    });

    const existing = await this.prisma.db.graduationCell.findUnique({
      where: {
        uniq_graduation_cell_tenant_agent_payer: {
          tenantId: input.tenantId,
          agentId,
          payer: input.payer,
        },
      },
    });

    const priorCases = existing?.cases ?? 0;
    const priorAccuracy = Number(existing?.accuracy?.toString?.() ?? 0);
    const nextAccuracy = computeRollingAccuracy(
      priorCases,
      priorAccuracy,
      !diverged,
      severity,
    );
    const nextCases = priorCases + 1;
    const verdict = evaluateGraduation({
      accuracyPct: nextAccuracy,
      cases: nextCases,
    });

    /*
      Drift is assessed on every comparison, because the cheapest moment to
      notice an agent has started being wrong is the case that proved it. The
      window is read back from the rows just written — including this one — so
      the figure the demotion is justified by is exactly the figure an auditor
      re-deriving it later will get.
    */
    const rows = await this.recentRows(input.tenantId, agentId, input.payer);
    const window = this.toOutcomes(rows);
    const drift = assessDrift({
      lifetime: { accuracyPct: nextAccuracy, cases: nextCases },
      window,
      storedMode: parseAgentMode(existing?.mode ?? ''),
      holdUntilCases: existing?.holdUntilCases ?? null,
    });

    /*
      The hold is enforced here, on the write, and nowhere else. `assessDrift`
      deliberately does not apply it to the mode it returns: a refractory period
      is a statement about what may be *granted*, and expressing it once — at the
      only place authority is persisted — is what stops a read path and a write
      path drifting apart about whether a hold is in force.
    */
    const held =
      drift.holdActive && rankOf(drift.mode) > rankOf(parseAgentMode(existing?.mode ?? ''));
    const nextMode = held ? parseAgentMode(existing?.mode ?? '') : drift.mode;

    const cell = await this.prisma.db.graduationCell.upsert({
      where: {
        uniq_graduation_cell_tenant_agent_payer: {
          tenantId: input.tenantId,
          agentId,
          payer: input.payer,
        },
      },
      create: {
        tenantId: input.tenantId,
        agentId,
        payer: input.payer,
        mode: nextMode,
        accuracy: nextAccuracy,
        cases: nextCases,
        holdUntilCases: drift.holdUntilCases ?? undefined,
        demotedAt: drift.drifted ? new Date() : undefined,
      },
      update: {
        mode: nextMode,
        accuracy: nextAccuracy,
        cases: nextCases,
        // Only written when a new demotion sets one; a null verdict leaves an
        // existing hold running rather than clearing it.
        ...(drift.holdUntilCases != null
          ? { holdUntilCases: drift.holdUntilCases, demotedAt: new Date() }
          : {}),
      },
    });

    if (drift.drifted) {
      await this.recordDemotion(input.tenantId, agentId, input.payer, drift);
    }

    /*
      Proposals are raised from the same rows the drift check used, and only after
      the cell is written. The order matters: authority is a safety control and
      must be in force before anything optional is attempted.
    */
    const proposedRuleCodes = await this.raiseProposals(input.tenantId, rows);

    return {
      persisted: true,
      shadowComparisonId: comparison.id,
      isDivergence: diverged,
      severity,
      proposedRuleCodes,
      drift: {
        detected: drift.drifted,
        demotedFrom: drift.demotedFrom,
        recentAccuracyPct: drift.recentAccuracyPct,
        windowSize: window.length,
        holdUntilCases: cell.holdUntilCases ?? null,
        reason: drift.reason,
      },
      graduation: {
        mode: cell.mode,
        accuracy: Number(cell.accuracy.toString()),
        cases: cell.cases,
        lowerBound: verdict.lowerBound,
        reason: drift.drifted ? drift.reason : verdict.reason,
      },
    };
  }

  /**
   * The most recent comparisons for one (agent × payer) cell, newest first.
   *
   * Scoped to rows that carry both attribution columns. A row written before
   * `20260827160000_drift_detection` has neither, and counting it would attribute
   * an observation to a payer it may not belong to — so it is excluded rather
   * than guessed at, and ages out of the window naturally.
   *
   * One query serves both consumers: the drift window and the divergence-pattern
   * check are two views of the same 50 rows, and reading them twice would double
   * the cost of every comparison to answer questions about identical data.
   */
  private async recentRows(tenantId: string, agentId: string, payer: string) {
    if (!this.prisma?.enabled) return [];
    return this.prisma.db.shadowComparison.findMany({
      where: { tenantId, agentId, payer },
      orderBy: { detectedAt: 'desc' },
      take: DRIFT_WINDOW,
      select: {
        isDivergence: true,
        humanDecision: true,
        agentDecision: true,
        payer: true,
        procedureCode: true,
      },
    });
  }

  private toOutcomes(
    rows: Awaited<ReturnType<ShadowGraduationService['recentRows']>>,
  ): WindowOutcome[] {
    return rows.map((r) => ({
      matched: !r.isDivergence,
      // Re-classified rather than stored: severity is a pure function of the two
      // labels, and deriving it keeps one definition of "under-call" in the
      // codebase instead of a column that can disagree with the function.
      severity: classifyDivergence(r.humanDecision, r.agentDecision),
    }));
  }

  private toObservations(
    rows: Awaited<ReturnType<ShadowGraduationService['recentRows']>>,
  ): DivergenceObservation[] {
    return rows.map((r) => ({
      payer: r.payer ?? '',
      procedureCode: r.procedureCode ?? '',
      severity: classifyDivergence(r.humanDecision, r.agentDecision),
      humanDecision: r.humanDecision,
    }));
  }

  /**
   * Raise, or refresh, the candidate rules a repeated divergence pattern implies.
   *
   * Best-effort and deliberately last: a proposal is a suggestion for a human, and
   * failing to write one must not roll back the comparison and the demotion that
   * are already persisted and already in force. Every row is written
   * `status = 'Under review'`, which the matcher does not load — see
   * `domain/rule-proposal.ts` for why that makes the human-in-the-loop
   * requirement an invariant rather than a convention.
   */
  private async raiseProposals(
    tenantId: string,
    rows: Awaited<ReturnType<ShadowGraduationService['recentRows']>>,
  ): Promise<string[]> {
    const candidates = proposalsFrom(this.toObservations(rows));
    if (candidates.length === 0) return [];

    const raised: string[] = [];
    for (const c of candidates) {
      try {
        /*
          Upsert on (tenantId, code). The code is a deterministic function of the
          shape, so the fourth divergence of a pattern updates the evidence on the
          existing proposal instead of creating a second one — deduplication by
          database constraint rather than by a check-then-write that two
          concurrent comparisons could both pass.
        */
        await this.prisma!.db.rule.upsert({
          where: { uniq_rule_tenant_code: { tenantId, code: c.code } },
          create: {
            tenantId,
            code: c.code,
            source: 'Medexa-Agent',
            payer: c.payer,
            workflowStep: 'PRE_AUTH',
            scope: `Procedure ${c.procedureCode}`,
            condition: c.condition,
            handling: c.handling,
            provenance: c.provenance,
            status: PROPOSAL_STATUS,
            addedFrom: 'shadow-divergence',
            procedureCodes: [c.procedureCode],
            createdBy: 'preauth-agent',
            updatedBy: 'preauth-agent',
          },
          /*
            Only the evidence is refreshed. `status` is untouched on purpose: a
            reviewer who has already retired a proposal must not have it silently
            reopened by the next matching divergence, and one who activated it
            must not have it demoted back to Under review by this code path.
          */
          update: {
            provenance: c.provenance,
            handling: c.handling,
            updatedBy: 'preauth-agent',
          },
        });
        raised.push(c.code);
      } catch (err) {
        this.logger.warn(
          `Rule proposal ${c.code} not written: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (raised.length > 0) {
      await this.recordProposalEvent(tenantId, candidates, raised);
    }
    return raised;
  }

  /** Surface proposals on the operator timeline; never allowed to fail the caller. */
  private async recordProposalEvent(
    tenantId: string,
    candidates: readonly ProposalCandidate[],
    raised: readonly string[],
  ): Promise<void> {
    try {
      const lead = candidates[0];
      await this.prisma!.db.learningEvent.create({
        data: {
          tenantId,
          date: new Date(),
          kind: 'RULE_PROPOSAL',
          title:
            raised.length === 1
              ? `Candidate rule ${lead.code} proposed for review`
              : `${raised.length} candidate rules proposed for review`,
          detail: candidates.map((c) => c.provenance).join(' | '),
          impact: 'Awaiting human review; not loaded by the matcher while Under review',
        },
      });
      /*
        These two topics were written as bare literals straight into
        `outbox_event`, bypassing `DomainEventName` and `makeDomainEvent`
        entirely — so they carried no §6.2 envelope at all: no event id, no
        actor, no correlation id. A consumer could not deduplicate them and an
        auditor could not tie one to the run that raised it. They are now built
        the same way as every other event; the name is checked by the union.
      */
      const proposalEvent = makeDomainEvent('preauth.rule.proposed', tenantId, {
        codes: raised,
        candidates: candidates.map((c) => ({
          code: c.code,
          payer: c.payer,
          procedureCode: c.procedureCode,
          direction: c.direction,
          evidenceCount: c.evidenceCount,
          proposedRequirement: c.proposedRequirement,
        })),
      });
      await this.prisma!.db.outboxEvent.create({
        data: {
          tenantId,
          topic: proposalEvent.type,
          payload: proposalEvent as unknown as object,
          published: false,
        },
      });
    } catch {
      /* the proposal is already persisted; its announcement is not the control */
    }
  }

  /**
   * Persist the demotion as something a human will actually see.
   *
   * Two writes, both best-effort. A `learning_event` row is what surfaces on the
   * operator timeline; an `outbox_event` row is what leaves the process, so a
   * downstream consumer can page someone. Neither is allowed to fail the
   * comparison that produced it: the demotion is already persisted on the cell
   * and is therefore already in force, so throwing here would roll back a safety
   * reduction because its notification failed.
   */
  private async recordDemotion(
    tenantId: string,
    agentId: string,
    payer: string,
    drift: ReturnType<typeof assessDrift>,
  ): Promise<void> {
    try {
      await this.prisma!.db.learningEvent.create({
        data: {
          tenantId,
          date: new Date(),
          kind: 'DEMOTION',
          title: `${agentId} demoted ${drift.demotedFrom} → ${drift.mode} for ${payer || 'UNKNOWN'}`,
          detail: drift.reason,
          impact: 'Authority reduced automatically; promotion held pending fresh evidence',
        },
      });
      const demotionEvent = makeDomainEvent('preauth.agent.demoted', tenantId, {
        agentId,
        payer,
        from: drift.demotedFrom,
        to: drift.mode,
        recentAccuracyPct: drift.recentAccuracyPct,
        holdUntilCases: drift.holdUntilCases,
        reason: drift.reason,
      });
      await this.prisma!.db.outboxEvent.create({
        data: {
          tenantId,
          topic: demotionEvent.type,
          payload: demotionEvent as unknown as object,
          published: false,
        },
      });
    } catch {
      /* notification is not the control; the demotion is already persisted */
    }
  }

  async recordFromAssessment(input: {
    tenantId: string;
    caseId: string | null;
    payer: string;
    requirement: string;
    humanDecision?: string | null;
    procedureCode?: string | null;
  }) {
    if (!input.caseId || !input.humanDecision?.trim()) return null;
    return this.recordComparison({
      tenantId: input.tenantId,
      caseId: input.caseId,
      payer: input.payer || 'UNKNOWN',
      humanDecision: input.humanDecision,
      agentDecision: agentDecisionFromRequirement(input.requirement),
      procedureCode: input.procedureCode ?? null,
    });
  }

  async getGraduation(tenantId: string, payer: string, agentId = 'preauth') {
    if (!this.prisma?.enabled) return null;
    return this.prisma.db.graduationCell.findUnique({
      where: {
        uniq_graduation_cell_tenant_agent_payer: {
          tenantId,
          agentId,
          payer,
        },
      },
    });
  }

  /**
   * The trust level this (agent, payer) cell has actually earned.
   *
   * Fails closed on every path that is not a positive, parseable, still-valid
   * grant: no database, no cell, an unreadable mode string, or a cell whose
   * stored mode is no longer supported by its own statistics all yield SHADOW.
   * The last case matters — the mode column is a cache of a decision made when
   * the cell was last written, and re-deriving it from `accuracy`/`cases` means
   * a hand-edited row cannot hand an agent authority the evidence does not
   * support.
   */
  async earnedMode(
    tenantId: string,
    payer: string,
    agentId = 'preauth',
  ): Promise<{ mode: AgentMode; reason: string }> {
    const cell = await this.getGraduation(tenantId, payer || 'UNKNOWN', agentId);
    if (!cell) {
      return {
        mode: AgentMode.SHADOW,
        reason: 'No graduation history for this agent and payer',
      };
    }
    const lifetime = {
      accuracyPct: Number(cell.accuracy?.toString?.() ?? 0),
      cases: cell.cases ?? 0,
    };
    const verdict = evaluateGraduation(lifetime);
    const stored = parseAgentMode(cell.mode);

    /*
      The recent window is consulted on the read path too, not only when a
      comparison is recorded. A cell that drifted and was demoted has that
      demotion in its `mode` column, so `narrowest` alone would be enough for
      that case — but a cell whose column was raised by hand, or whose last
      comparison predates the window columns, would otherwise hand out authority
      the recent evidence does not support. Re-deriving here means the authority
      an agent is granted at call time is justified by the rows as they stand at
      call time.
    */
    const window = this.toOutcomes(
      await this.recentRows(tenantId, agentId, payer || 'UNKNOWN'),
    );
    const drift = assessDrift({
      lifetime,
      window,
      storedMode: stored,
      holdUntilCases: cell.holdUntilCases ?? null,
    });

    // Belt and braces: `assessDrift` already caps at `narrowest(stored,
    // lifetime)`, but stating the floor here means a future change to that
    // function cannot widen authority through this path unnoticed.
    const mode = narrowest(drift.mode, narrowest(stored, verdict.mode));
    return {
      mode,
      reason:
        mode === drift.mode
          ? drift.reason
          : `${drift.reason}; held at ${mode} by the persisted cell`,
    };
  }
}
