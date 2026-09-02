import { AgentMode, MIN_GRADUATION_VOLUME, rankOf } from '../constants/agent-mode';
import {
  DRIFT_WINDOW,
  MIN_DRIFT_WINDOW,
  assessDrift,
  demoteOneLevel,
  recentModeFor,
  windowedAccuracyPct,
  type WindowOutcome,
} from './drift';
import { evaluateGraduation } from './shadow-graduation';

/**
 * Drift detection — the demotion half of the trust ladder.
 *
 * The defect under test is arithmetic, not stylistic: a lifetime average cannot
 * move fast enough to demote an agent that has just started being wrong. Every
 * case below is written against that number, so a regression that reintroduces
 * the lifetime-only rule fails here rather than in production.
 */

const MATCH: WindowOutcome = { matched: true, severity: 'NONE' };
const UNSAFE: WindowOutcome = { matched: false, severity: 'UNDER_CALL' };
const SAFE_MISS: WindowOutcome = { matched: false, severity: 'OVER_CALL' };

function windowOf(size: number, bad: WindowOutcome[] = []): WindowOutcome[] {
  return [...bad, ...Array.from({ length: Math.max(0, size - bad.length) }, () => MATCH)];
}

describe('windowedAccuracyPct — same error costs as the lifetime figure', () => {
  it('is 100% for a clean window', () => {
    expect(windowedAccuracyPct(windowOf(DRIFT_WINDOW))).toBe(100);
  });

  it('is 0% for an empty window rather than undefined or NaN', () => {
    expect(windowedAccuracyPct([])).toBe(0);
  });

  it('prices one unsafe call in fifty at the level that loses transmit but keeps draft', () => {
    const pct = windowedAccuracyPct(windowOf(50, [UNSAFE]));
    // One case of credit lost plus three of extra weight = 46/50.
    expect(pct).toBe(92);
    // Which is the whole point of the window size: below Autonomous, above Assist.
    expect(pct).toBeLessThan(96);
    expect(pct).toBeGreaterThan(88);
  });

  it('prices a safe miss at one case, not four', () => {
    expect(windowedAccuracyPct(windowOf(50, [SAFE_MISS]))).toBe(98);
  });

  it('never goes below zero however bad the run', () => {
    const allUnsafe = Array.from({ length: 30 }, () => UNSAFE);
    expect(windowedAccuracyPct(allUnsafe)).toBe(0);
  });
});

describe('demoteOneLevel — one step, Shadow is the floor', () => {
  it('steps Autonomous down to Assist', () => {
    expect(demoteOneLevel(AgentMode.AUTONOMOUS)).toBe(AgentMode.ASSIST);
  });

  it('steps Assist down to Shadow', () => {
    expect(demoteOneLevel(AgentMode.ASSIST)).toBe(AgentMode.SHADOW);
  });

  it('leaves Shadow where it is', () => {
    expect(demoteOneLevel(AgentMode.SHADOW)).toBe(AgentMode.SHADOW);
  });
});

describe('the defect: a long clean history hides a recent collapse', () => {
  /*
    99% over 1000 cases, not 97% over 500. The Wilson lower bound at 97/500 is
    ~95.1%, which is Assist — so a 500-case cell never held Autonomous in the
    first place and would prove nothing about demoting from it. This fixture is
    the smallest one that genuinely clears the 96% Autonomous threshold.
  */
  const lifetime = { accuracyPct: 99, cases: 1000 };

  it('grants Autonomous on the lifetime figure alone when the window agrees', () => {
    const verdict = assessDrift({
      lifetime,
      window: windowOf(DRIFT_WINDOW),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.drifted).toBe(false);
    expect(verdict.mode).toBe(AgentMode.AUTONOMOUS);
  });

  it('demotes the same cell when the recent window has collapsed, even though the lifetime average has barely moved', () => {
    const window = windowOf(DRIFT_WINDOW, Array.from({ length: 10 }, () => UNSAFE));
    const verdict = assessDrift({
      lifetime,
      window,
      storedMode: AgentMode.AUTONOMOUS,
    });

    // The statistic the old code used is still healthy...
    expect(evaluateGraduation(lifetime).mode).toBe(AgentMode.AUTONOMOUS);
    // ...and the new one is not.
    expect(verdict.drifted).toBe(true);
    expect(verdict.demotedFrom).toBe(AgentMode.AUTONOMOUS);
    expect(verdict.mode).toBe(AgentMode.ASSIST);
  });

  it('demotes one level only, never straight to Shadow, however bad the window', () => {
    const verdict = assessDrift({
      lifetime,
      window: Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.recentAccuracyPct).toBe(0);
    expect(verdict.mode).toBe(AgentMode.ASSIST);
  });

  it('takes a second detection, from the already-demoted mode, to reach Shadow', () => {
    const first = assessDrift({
      lifetime,
      window: Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
      storedMode: AgentMode.AUTONOMOUS,
    });
    const second = assessDrift({
      lifetime: { accuracyPct: 99, cases: lifetime.cases + MIN_GRADUATION_VOLUME },
      window: Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
      storedMode: first.mode,
      holdUntilCases: first.holdUntilCases,
    });
    expect(second.drifted).toBe(true);
    expect(second.mode).toBe(AgentMode.SHADOW);
  });

  it('states the figures the demotion rests on, so the reason is auditable', () => {
    const verdict = assessDrift({
      lifetime,
      window: Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.reason).toContain('Drift detected');
    expect(verdict.reason).toContain('1000');
    expect(verdict.reason).toContain(String(MIN_GRADUATION_VOLUME));
  });
});

describe('too little recent evidence is not evidence of drift', () => {
  const lifetime = { accuracyPct: 99, cases: 1000 };

  it('does not assess drift below the minimum window', () => {
    const verdict = assessDrift({
      lifetime,
      window: Array.from({ length: MIN_DRIFT_WINDOW - 1 }, () => UNSAFE),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.drifted).toBe(false);
    expect(verdict.mode).toBe(AgentMode.AUTONOMOUS);
    expect(verdict.recentMode).toBeNull();
    expect(verdict.recentAccuracyPct).toBeNull();
    expect(verdict.reason).toContain('too small');
  });

  it('does not punish a short-but-sufficient clean window for its size, because the recent figure is a rate and not a confidence bound', () => {
    const size = MIN_DRIFT_WINDOW;
    // Below the volume the *promotion* bound demands — which is exactly the case
    // that would misfire if the window were scored through `evaluateGraduation`.
    expect(size).toBeLessThan(MIN_GRADUATION_VOLUME);
    const verdict = assessDrift({
      lifetime,
      window: windowOf(size),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.recentAccuracyPct).toBe(100);
    expect(verdict.recentMode).toBe(AgentMode.AUTONOMOUS);
    expect(verdict.drifted).toBe(false);
    expect(verdict.mode).toBe(AgentMode.AUTONOMOUS);
  });

  it('scores the recent rate against the ladder thresholds directly', () => {
    expect(recentModeFor(100)).toBe(AgentMode.AUTONOMOUS);
    expect(recentModeFor(96)).toBe(AgentMode.AUTONOMOUS);
    expect(recentModeFor(95.99)).toBe(AgentMode.ASSIST);
    expect(recentModeFor(88)).toBe(AgentMode.ASSIST);
    expect(recentModeFor(87.99)).toBe(AgentMode.SHADOW);
    expect(recentModeFor(0)).toBe(AgentMode.SHADOW);
  });
});

describe('the refractory period survives a good stretch', () => {
  it('reports the hold as active while lifetime cases are short of the target', () => {
    const verdict = assessDrift({
      lifetime: { accuracyPct: 97, cases: 505 },
      window: windowOf(DRIFT_WINDOW),
      storedMode: AgentMode.ASSIST,
      holdUntilCases: 530,
    });
    expect(verdict.holdActive).toBe(true);
    expect(verdict.reason).toContain('held until 530');
  });

  it('releases the hold once the case count reaches the target', () => {
    const verdict = assessDrift({
      lifetime: { accuracyPct: 97, cases: 530 },
      window: windowOf(DRIFT_WINDOW),
      storedMode: AgentMode.ASSIST,
      holdUntilCases: 530,
    });
    expect(verdict.holdActive).toBe(false);
  });

  it('measures the hold in fresh cases, not wall-clock time', () => {
    const verdict = assessDrift({
      lifetime: { accuracyPct: 99, cases: 500 },
      window: Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
      storedMode: AgentMode.AUTONOMOUS,
    });
    expect(verdict.holdUntilCases).toBe(500 + MIN_GRADUATION_VOLUME);
  });

  it('does not set a new hold when nothing drifted, so an existing one is left running rather than reset', () => {
    const verdict = assessDrift({
      lifetime: { accuracyPct: 97, cases: 505 },
      window: windowOf(DRIFT_WINDOW),
      storedMode: AgentMode.ASSIST,
      holdUntilCases: 530,
    });
    expect(verdict.drifted).toBe(false);
    expect(verdict.holdUntilCases).toBeNull();
  });
});

describe('the invariant: drift can only ever reduce authority', () => {
  const lifetimes = [
    { accuracyPct: 100, cases: 1000 },
    { accuracyPct: 97, cases: 500 },
    { accuracyPct: 90, cases: 40 },
    { accuracyPct: 99, cases: 5 },
    { accuracyPct: 0, cases: 0 },
  ];
  const windows: WindowOutcome[][] = [
    [],
    windowOf(MIN_DRIFT_WINDOW),
    windowOf(DRIFT_WINDOW),
    windowOf(DRIFT_WINDOW, [UNSAFE]),
    windowOf(DRIFT_WINDOW, [UNSAFE, UNSAFE, SAFE_MISS]),
    Array.from({ length: DRIFT_WINDOW }, () => UNSAFE),
  ];
  const stored = [AgentMode.SHADOW, AgentMode.ASSIST, AgentMode.AUTONOMOUS];

  it('never returns a mode wider than the lifetime evidence supports, for any combination', () => {
    for (const lifetime of lifetimes) {
      const ceiling = rankOf(evaluateGraduation(lifetime).mode);
      for (const window of windows) {
        for (const storedMode of stored) {
          const verdict = assessDrift({ lifetime, window, storedMode });
          expect(rankOf(verdict.mode)).toBeLessThanOrEqual(ceiling);
          expect(rankOf(verdict.mode)).toBeLessThanOrEqual(rankOf(storedMode));
        }
      }
    }
  });

  it('flags demotedFrom exactly when it lowered authority, and not otherwise', () => {
    for (const lifetime of lifetimes) {
      for (const window of windows) {
        for (const storedMode of stored) {
          const v = assessDrift({ lifetime, window, storedMode });
          if (v.drifted) {
            expect(v.demotedFrom).not.toBeNull();
            expect(rankOf(v.mode)).toBeLessThan(rankOf(v.demotedFrom!));
          } else {
            expect(v.demotedFrom).toBeNull();
          }
        }
      }
    }
  });
});
