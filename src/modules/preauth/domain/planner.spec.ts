import { AgentMode } from '../constants/agent-mode';
import { AuthRequirement } from '../../rules/constants/rule-enums';
import {
  MAX_PLAN_STEPS,
  planPreauthRun,
  skipReason,
  type PlanGoals,
} from './planner';

/**
 * The planner is the agent's own decision record, so it is tested to the same
 * standard as a rule decision: same inputs, same plan, and every decline carries
 * a reason a reviewer can read. No I/O, no model, no clock.
 */

const ALL: PlanGoals = {
  draftNarrative: true,
  buildClaim: true,
  submit: true,
  hasHumanDecision: false,
};
const NONE: PlanGoals = {
  draftNarrative: false,
  buildClaim: false,
  submit: false,
  hasHumanDecision: false,
};

const assessed = (requirement: string, dryRun = false) => ({
  assessment: { requirement, decisionCode: 'X', dryRun },
});

const tools = (goals: PlanGoals, mode: AgentMode, obs = {}) =>
  planPreauthRun(goals, mode, obs).steps.map((s) => s.tool);

describe('planner — assessment comes first and unconditionally', () => {
  it('plans assess even when no other goal was requested', () => {
    expect(tools(NONE, AgentMode.SHADOW)).toEqual(['assess']);
  });

  it('drops assess once it has been observed, and does not re-plan it', () => {
    // Idempotence matters because the executor calls the planner again after
    // each observation; a planner that re-added `assess` would loop.
    expect(tools(NONE, AgentMode.SHADOW, assessed(AuthRequirement.REQUIRED))).toEqual([]);
  });

  it('marks a pre-assessment plan unsettled and a post-assessment plan settled', () => {
    expect(planPreauthRun(ALL, AgentMode.SHADOW).settled).toBe(false);
    expect(
      planPreauthRun(ALL, AgentMode.SHADOW, assessed(AuthRequirement.REQUIRED)).settled,
    ).toBe(true);
  });
});

describe('planner — the plan an operator inspects is the plan that runs', () => {
  it('names submit as skipped rather than omitting it below Autonomous', () => {
    /*
      The exact drift that existed before: the dry-run plan omitted `submit`
      entirely while the executor still emitted a submit step reporting a
      refusal. Two different accounts of the same run. Now there is one.
    */
    const plan = planPreauthRun(ALL, AgentMode.SHADOW, assessed(AuthRequirement.REQUIRED));
    expect(plan.steps.map((s) => s.tool)).not.toContain('submit');
    expect(skipReason(plan, 'submit')).toMatch(/Shadow authority/i);
    expect(skipReason(plan, 'submit')).toMatch(/Autonomous/);
  });

  it('plans submit under Autonomous authority', () => {
    expect(
      tools(ALL, AgentMode.AUTONOMOUS, assessed(AuthRequirement.REQUIRED)),
    ).toContain('submit');
  });

  it('gives every step a reason', () => {
    const plan = planPreauthRun(ALL, AgentMode.AUTONOMOUS, assessed(AuthRequirement.REQUIRED));
    for (const s of plan.steps) expect(s.reason.length).toBeGreaterThan(10);
    for (const s of plan.skipped) expect(s.reason.length).toBeGreaterThan(10);
  });

  it('is deterministic — identical inputs give an identical plan', () => {
    const a = planPreauthRun(ALL, AgentMode.AUTONOMOUS, assessed(AuthRequirement.CONDITIONAL));
    const b = planPreauthRun(ALL, AgentMode.AUTONOMOUS, assessed(AuthRequirement.CONDITIONAL));
    expect(a).toEqual(b);
  });
});

describe('planner — NotRequired is terminal', () => {
  const plan = planPreauthRun(ALL, AgentMode.AUTONOMOUS, assessed(AuthRequirement.NOT_REQUIRED));

  it('plans nothing downstream of a released determination', () => {
    expect(plan.steps).toHaveLength(0);
  });

  it('explains each decline instead of leaving the run silent', () => {
    expect(skipReason(plan, 'draftNarrative')).toMatch(/no medical necessity to argue/i);
    expect(skipReason(plan, 'buildFhirClaim')).toMatch(/no prior-authorization packet/i);
    expect(skipReason(plan, 'submit')).toMatch(/nothing to authorize/i);
  });

  it('would previously have drafted a narrative and been refused by the gate', () => {
    // `canDraftNecessityNarrative` rejects a NOT_REQUIRED case with a 422. The
    // planner turning that into a stated decision is the difference between an
    // agent that reasons and one that discovers its limits by exception.
    expect(skipReason(plan, 'queryClinicalContext')).toBeTruthy();
  });
});

describe('planner — the other four determinations are not terminal', () => {
  for (const requirement of [
    AuthRequirement.REQUIRED,
    AuthRequirement.CONDITIONAL,
    AuthRequirement.UNABLE_TO_DETERMINE,
    AuthRequirement.MANUAL_VERIFICATION,
  ]) {
    it(`plans the full chain for ${requirement}`, () => {
      /*
        UnableToDetermine and ManualVerification are included deliberately: both
        mean "not released", so the packet and the narrative still matter — the
        narrative gate will class them as EXPLANATION rather than SUBMISSION and
        write for a human reviewer. Treating them as terminal would hide exactly
        the cases that most need a human to read something.
      */
      expect(tools(ALL, AgentMode.AUTONOMOUS, assessed(requirement))).toEqual([
        'queryClinicalContext',
        'draftNarrative',
        'buildFhirClaim',
        'buildPriorRequestXml',
        'submit',
      ]);
    });
  }
});

describe('planner — a failed packet withdraws submission', () => {
  it('declines submit when packet validation has failed', () => {
    const plan = planPreauthRun(ALL, AgentMode.AUTONOMOUS, {
      ...assessed(AuthRequirement.REQUIRED),
      packetValid: false,
    });
    expect(plan.steps.map((s) => s.tool)).not.toContain('submit');
    expect(skipReason(plan, 'submit')).toMatch(/invalid packet/i);
  });

  it('still plans submit when no packet was requested — absent evidence is not negative evidence', () => {
    /*
      `SubmissionService` runs the real readiness and human-approval gates. If the
      planner refused here on the mere absence of a packet verdict it would be a
      second gate with its own opinion, free to drift from the one that actually
      protects the payer boundary.
    */
    const plan = planPreauthRun(
      { ...ALL, buildClaim: false },
      AgentMode.AUTONOMOUS,
      assessed(AuthRequirement.REQUIRED),
    );
    expect(plan.steps.map((s) => s.tool)).toContain('submit');
  });

  it('keeps submit when the packet validated', () => {
    const plan = planPreauthRun(ALL, AgentMode.AUTONOMOUS, {
      ...assessed(AuthRequirement.REQUIRED),
      packetValid: true,
    });
    expect(plan.steps.map((s) => s.tool)).toContain('submit');
  });
});

describe('planner — a dry-run assessment establishes nothing', () => {
  const plan = planPreauthRun(
    { ...ALL, hasHumanDecision: true },
    AgentMode.SHADOW,
    assessed(AuthRequirement.REQUIRED, true),
  );

  it('plans no downstream tool on a placeholder determination', () => {
    expect(plan.steps).toHaveLength(0);
  });

  it('says why, rather than looking like an empty request', () => {
    // A narrative built on a determination that was never established is worse
    // than none, because it looks finished.
    expect(skipReason(plan, 'draftNarrative')).toMatch(/dry run/i);
    expect(skipReason(plan, 'shadowCompare')).toMatch(/dry run/i);
  });
});

describe('planner — shadow comparison is a Shadow-mode control', () => {
  it('plans the comparison in Shadow mode when a human decision exists', () => {
    expect(
      tools({ ...NONE, hasHumanDecision: true }, AgentMode.SHADOW, assessed(AuthRequirement.REQUIRED)),
    ).toEqual(['shadowCompare']);
  });

  it('declines it in Autonomous mode with the mode named', () => {
    const plan = planPreauthRun(
      { ...NONE, hasHumanDecision: true },
      AgentMode.AUTONOMOUS,
      assessed(AuthRequirement.REQUIRED),
    );
    expect(plan.steps).toHaveLength(0);
    expect(skipReason(plan, 'shadowCompare')).toMatch(/Shadow-mode control/i);
  });

  it('plans nothing when there is no human decision to compare against', () => {
    expect(skipReason(planPreauthRun(NONE, AgentMode.SHADOW, assessed(AuthRequirement.REQUIRED)), 'shadowCompare')).toBeNull();
  });
});

describe('planner — the step budget is a real ceiling', () => {
  it('never plans more steps than the budget allows', () => {
    const plan = planPreauthRun(
      { ...ALL, hasHumanDecision: true },
      AgentMode.AUTONOMOUS,
      assessed(AuthRequirement.REQUIRED),
    );
    expect(plan.budget.limit).toBe(MAX_PLAN_STEPS);
    expect(plan.budget.planned).toBe(plan.steps.length);
    expect(plan.steps.length).toBeLessThanOrEqual(MAX_PLAN_STEPS);
  });

  it('leaves exactly one step of headroom for the longest legitimate plan', () => {
    // The longest plan is assess + six tools = seven. If a future tool pushes
    // this to the limit, this assertion fails and the budget is reconsidered
    // deliberately rather than the ceiling being hit at runtime.
    const longest = planPreauthRun({ ...ALL, hasHumanDecision: true }, AgentMode.AUTONOMOUS);
    expect(longest.steps.length).toBeLessThan(MAX_PLAN_STEPS);
  });
});
