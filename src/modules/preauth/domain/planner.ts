import { AgentMode } from '../constants/agent-mode';
import { AuthRequirement } from '../../rules/constants/rule-enums';

/**
 * The pre-auth planner — an explicit, pure state machine over the tool set.
 *
 * ── What was wrong with the previous arrangement ────────────────────────────
 * `PreauthAgent.run` was a fixed chain of `if (flag) { … }` blocks. Three
 * consequences, none of them cosmetic:
 *
 *   1. **The plan and the execution were two different pieces of code.** The
 *      `dryRun` branch built a literal array of step names; the real path built
 *      its behaviour from separate conditions. Nothing kept them in agreement,
 *      and they had already drifted — the plan omitted `submit` whenever
 *      authority was below Autonomous, while the execution path still emitted a
 *      `submit` step (a refusal). An operator inspecting the plan therefore saw
 *      a different run from the one that would happen.
 *   2. **No preconditions.** A goal was executed because the caller asked for
 *      it, not because the state made it meaningful: `draftNarrative` ran for a
 *      `NotRequired` determination and was rejected by the narrative gate with a
 *      422; `submit` ran even when packet validation had just failed. Work that
 *      cannot succeed was still attempted, and the reason it could not succeed
 *      was discovered by exception rather than stated in advance.
 *   3. **No budget.** Nothing bounded the number of tool invocations, so a
 *      future replan step had no ceiling to respect.
 *
 * ── Why a pure function ────────────────────────────────────────────────────
 * HLD §7 requires a decision record that can be re-derived: rule inputs in,
 * same result out. The same standard should hold for the agent's *own*
 * decisions — why it ran a tool, and more importantly why it did not. Keeping
 * planning free of I/O means the plan is a value that can be logged, diffed
 * between runs, and asserted in a test without a database, a model endpoint, or
 * a payer.
 *
 * ── Why skipped steps are returned rather than dropped ─────────────────────
 * "The agent did not draft a narrative" and "the agent decided a narrative was
 * meaningless for a NotRequired determination" are different facts, and only the
 * second is reviewable. Every goal the planner declines appears in `skipped`
 * with its reason, so the run record answers the question an operator actually
 * asks.
 *
 * ── What this deliberately does NOT do ─────────────────────────────────────
 * It does not re-implement a single authorization or safety gate. Authority is
 * still checked by `AgentAuthority`, human approval still by the persisted
 * `preauth_review` row inside `SubmissionService`, drafting eligibility still by
 * `canDraftNecessityNarrative`. A planner that duplicated those would create a
 * second copy that can drift from the real one — and the copy the agent holds is
 * the one an attacker would try to satisfy. The planner only decides what is
 * *worth attempting*; the gates decide what is *allowed*.
 */

/** The complete tool vocabulary. A step outside this set cannot be planned. */
export type PreauthTool =
  | 'assess'
  | 'queryClinicalContext'
  | 'draftNarrative'
  | 'buildFhirClaim'
  | 'buildPriorRequestXml'
  | 'submit'
  | 'shadowCompare';

/**
 * Hard ceiling on tool invocations in one run.
 *
 * Seven tools exist and the longest legitimate plan uses all seven, so eight
 * leaves exactly one replan step and no more. The point is not to save cost — it
 * is that an agent with no bound is an agent whose worst case is unknown, and
 * the worst case here transmits to a payer.
 */
export const MAX_PLAN_STEPS = 8;

export interface PlanGoals {
  readonly draftNarrative: boolean;
  readonly buildClaim: boolean;
  readonly submit: boolean;
  /** A human decision to compare against; only meaningful in Shadow mode. */
  readonly hasHumanDecision: boolean;
}

/**
 * What the agent has learned so far. Absent fields mean "not yet observed", which
 * is why they are optional rather than defaulted — "not observed" and "observed
 * false" lead to different plans, and collapsing them is how a precondition
 * becomes a guess.
 */
export interface PlanObservations {
  readonly assessment?: {
    readonly requirement: string;
    readonly decisionCode: string;
    /** True when the assessment could not run for real (no database). */
    readonly dryRun: boolean;
  };
  /** Set once packet validation has produced a verdict. */
  readonly packetValid?: boolean;
}

export interface PlanStep {
  readonly tool: PreauthTool;
  /** Why this step is in the plan — carried into the run record. */
  readonly reason: string;
}

export interface SkippedStep {
  readonly tool: PreauthTool;
  readonly reason: string;
}

export interface PreauthPlan {
  readonly steps: readonly PlanStep[];
  readonly skipped: readonly SkippedStep[];
  readonly budget: { readonly limit: number; readonly planned: number };
  /** True when planning is complete: the assessment has been observed. */
  readonly settled: boolean;
}

/**
 * Derive the plan from goals, earned authority and observations so far.
 *
 * Called twice per run: once before `assess` (an unsettled plan — everything
 * downstream is provisional because the determination is unknown), and once
 * after, when the requirement is known and the provisional steps can be
 * confirmed or declined with a reason. That is the observe→replan cycle, made
 * explicit rather than implied by control flow.
 */
export function planPreauthRun(
  goals: PlanGoals,
  mode: AgentMode,
  obs: PlanObservations = {},
): PreauthPlan {
  const steps: PlanStep[] = [];
  const skipped: SkippedStep[] = [];

  const add = (tool: PreauthTool, reason: string) => {
    if (steps.length >= MAX_PLAN_STEPS) {
      skipped.push({ tool, reason: `Step budget of ${MAX_PLAN_STEPS} exhausted` });
      return;
    }
    steps.push({ tool, reason });
  };

  const assessed = obs.assessment;

  if (!assessed) {
    add('assess', 'Determination is the precondition of every other step');
  }

  /*
    Before the assessment there is nothing to reason about, so the plan stays
    provisional: the goals are echoed as intended steps without preconditions
    applied. Marking it `settled: false` is what tells a reader that a `dryRun`
    plan is a statement of intent and not a prediction of the run.
  */
  const provisional = !assessed;

  /*
    A dry-run assessment means the determination is a placeholder — the database
    was unavailable. Every downstream tool would be operating on a fact that was
    never established, and a narrative or a packet built on a placeholder is
    worse than none, because it looks finished.
  */
  if (assessed?.dryRun) {
    for (const tool of ['queryClinicalContext', 'draftNarrative', 'buildFhirClaim',
      'buildPriorRequestXml', 'submit', 'shadowCompare'] as PreauthTool[]) {
      if (wanted(tool, goals, mode)) {
        skipped.push({ tool, reason: 'Assessment was a dry run; no determination to build on' });
      }
    }
    return {
      steps, skipped, settled: true,
      budget: { limit: MAX_PLAN_STEPS, planned: steps.length },
    };
  }

  /*
    `NotRequired` is the one determination that releases the case, and it is
    terminal: there is no authorization to justify, no packet to assemble and
    nothing to submit. Attempting them anyway is how the previous version earned
    a 422 from the narrative gate on a perfectly correct determination.
  */
  const released = assessed?.requirement === AuthRequirement.NOT_REQUIRED;

  if (goals.draftNarrative) {
    if (released) {
      skipped.push({
        tool: 'draftNarrative',
        reason: 'Determination is NotRequired; there is no medical necessity to argue',
      });
      skipped.push({
        tool: 'queryClinicalContext',
        reason: 'Only useful as narrative input, and no narrative is planned',
      });
    } else {
      add('queryClinicalContext', 'Structured evidence improves narrative grounding');
      add(
        'draftNarrative',
        provisional
          ? 'Requested; conditional on the determination'
          : `Determination ${assessed!.requirement} requires a necessity narrative`,
      );
    }
  }

  if (goals.buildClaim) {
    if (released) {
      skipped.push({
        tool: 'buildFhirClaim',
        reason: 'Determination is NotRequired; no prior-authorization packet applies',
      });
      skipped.push({ tool: 'buildPriorRequestXml', reason: 'No packet to accompany' });
    } else {
      add('buildFhirClaim', 'WP-41 FHIR packet for the payer');
      add('buildPriorRequestXml', 'DHA prior-request XML alongside the FHIR packet');
    }
  }

  if (goals.submit) {
    if (released) {
      skipped.push({
        tool: 'submit',
        reason: 'Determination is NotRequired; nothing to authorize',
      });
    } else if (mode !== AgentMode.AUTONOMOUS) {
      /*
        Reported as a skip with the earned mode named, not omitted. The previous
        `dryRun` plan silently dropped this step while the execution path emitted
        a refusal, so the plan and the run disagreed about whether submission was
        even considered.
      */
      skipped.push({
        tool: 'submit',
        reason: `Agent holds ${mode} authority; transmission requires ${AgentMode.AUTONOMOUS}`,
      });
    } else if (goals.buildClaim && obs.packetValid === false) {
      /*
        Only blocking when a verdict exists and is negative. If no packet was
        built there is no evidence either way, and `SubmissionService` runs its
        own readiness gate — refusing here on absent evidence would be a second
        gate that can drift from the real one.
      */
      skipped.push({
        tool: 'submit',
        reason: 'Packet validation failed; transmitting an invalid packet would be rejected',
      });
    } else {
      add('submit', 'Autonomous authority and a valid packet');
    }
  }

  if (goals.hasHumanDecision) {
    if (mode === AgentMode.SHADOW) {
      add('shadowCompare', 'Shadow mode: record agreement or divergence for graduation');
    } else {
      skipped.push({
        tool: 'shadowCompare',
        reason: `Comparison is a Shadow-mode control; agent is in ${mode}`,
      });
    }
  }

  return {
    steps,
    skipped,
    settled: Boolean(assessed),
    budget: { limit: MAX_PLAN_STEPS, planned: steps.length },
  };
}

/** Whether a goal asked for this tool at all — used only to report dry-run skips honestly. */
function wanted(tool: PreauthTool, goals: PlanGoals, mode: AgentMode): boolean {
  switch (tool) {
    case 'queryClinicalContext':
    case 'draftNarrative':
      return goals.draftNarrative;
    case 'buildFhirClaim':
    case 'buildPriorRequestXml':
      return goals.buildClaim;
    case 'submit':
      return goals.submit;
    case 'shadowCompare':
      return goals.hasHumanDecision && mode === AgentMode.SHADOW;
    default:
      return false;
  }
}

/** Convenience for the executor: is this tool in the plan? */
export function planIncludes(plan: PreauthPlan, tool: PreauthTool): boolean {
  return plan.steps.some((s) => s.tool === tool);
}

/** The reason a tool was declined, or null when it was not declined. */
export function skipReason(plan: PreauthPlan, tool: PreauthTool): string | null {
  return plan.skipped.find((s) => s.tool === tool)?.reason ?? null;
}
