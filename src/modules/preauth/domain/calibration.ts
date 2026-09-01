/**
 * Probability calibration for the approval-likelihood score — pure core.
 *
 * ── The defect this fixes ──────────────────────────────────────────────────
 * `computeApprovalLikelihood` returns a weighted feature sum out of 100. It is
 * explainable and it *orders* cases sensibly, but it is not a probability: there
 * is no sense in which the cases scoring 80 get approved 80% of the time. The
 * weights were chosen by hand, so the number is a score on an arbitrary scale
 * wearing a percent sign. Anything that acts on it — a release gate, a triage
 * queue, an operator deciding whether to chase a document — is acting on a
 * quantity nobody has checked against reality.
 *
 * Calibration is the mapping from that score to the observed approval rate. Once
 * fitted, "72%" means 72% of historically comparable cases were approved, which
 * is the only reading under which a threshold like "chase anything under 60%" is
 * a defensible decision rather than a guess.
 *
 * ── Why isotonic regression, not Platt scaling ─────────────────────────────
 * Platt scaling fits a sigmoid — two parameters, and it assumes the miscalibration
 * has a sigmoid shape. The distortion here does not: it comes from hand-set
 * additive weights, so it is piecewise and can flatten in the middle of the range
 * without being symmetric. Isotonic regression assumes only what we actually
 * believe — that a higher score should never mean a lower approval probability —
 * and fits the best non-decreasing step function under that single constraint.
 * Monotonicity is also the property that keeps the score's *explanations* honest:
 * a factor that raises the raw score can never lower the reported probability, so
 * `topFactors` cannot contradict the number it sits next to.
 *
 * ── Why it can only ever be advisory ───────────────────────────────────────
 * No gate in this module consults a calibrated probability, and none should. A
 * learned quantity that changes as data arrives is the wrong kind of thing to
 * hang a release decision on — the SOW's release conditions are rule-based and
 * auditable, and a case must be releasable for reasons a human can restate. The
 * probability informs *priority and effort*, never *permission*.
 */

/** A settled historical observation: what we predicted, and what happened. */
export interface CalibrationSample {
  /** Raw score as produced by `computeApprovalLikelihood`, 0–100. */
  readonly rawScore: number;
  /** True when the payer approved. */
  readonly approved: boolean;
}

/**
 * A fitted step of the calibration map: raw scores in `[rawFrom, rawTo]` were
 * approved at `probability`.
 */
export interface CalibrationBin {
  readonly rawFrom: number;
  readonly rawTo: number;
  readonly probability: number;
  readonly sampleCount: number;
}

export interface CalibrationMap {
  readonly bins: readonly CalibrationBin[];
  readonly sampleCount: number;
  /** Mean squared error of the calibrated probability against the outcome. */
  readonly brierScore: number;
  /** Same for the uncalibrated score, so the improvement is measurable. */
  readonly rawBrierScore: number;
  readonly fittedAt: string;
}

/**
 * Below this many settled outcomes the map is not fitted at all.
 *
 * The same principle as `MIN_GRADUATION_VOLUME`: a step function fitted to thirty
 * points will happily report 100% for a bin containing two approvals, and a
 * confident wrong probability is worse than an honest arbitrary score. Until the
 * threshold is met the raw score is returned unchanged and labelled uncalibrated,
 * so a consumer can tell the difference.
 */
export const MIN_CALIBRATION_SAMPLES = 200;

/**
 * Pool Adjacent Violators — the standard isotonic regression fit, O(n) after the
 * sort.
 *
 * Samples are sorted by raw score and each starts as its own bin. Wherever an
 * adjacent pair violates monotonicity (an earlier bin has a higher approval rate
 * than a later one) the two are pooled into their weighted mean and the check
 * repeats backwards, since pooling can create a new violation with the bin before.
 * The result is the unique least-squares non-decreasing fit.
 */
export function fitIsotonic(samples: readonly CalibrationSample[]): CalibrationMap | null {
  if (samples.length < MIN_CALIBRATION_SAMPLES) return null;

  const sorted = [...samples].sort((a, b) => a.rawScore - b.rawScore);

  // Each entry: [sumApproved, count, minRaw, maxRaw].
  const stack: Array<{ sum: number; count: number; from: number; to: number }> = [];

  for (const s of sorted) {
    const raw = clampPct(s.rawScore);
    stack.push({ sum: s.approved ? 1 : 0, count: 1, from: raw, to: raw });

    // Pool backwards while the previous bin's rate exceeds this one's.
    while (stack.length > 1) {
      const last = stack[stack.length - 1];
      const prev = stack[stack.length - 2];
      if (prev.sum / prev.count <= last.sum / last.count) break;
      stack.pop();
      prev.sum += last.sum;
      prev.count += last.count;
      prev.to = last.to;
    }
  }

  /*
    Coalesce. PAVA pools only strict violations, so a corpus of ties leaves one
    singleton bin per sample — mathematically the same function, but a useless map:
    hundreds of bins carrying one identical probability, and adjacent bins covering
    the *same* raw score, which would make a lookup by bin midpoint ambiguous.
    Merging adjacent bins that share a probability or overlap in raw range gives the
    same fit expressed in the fewest bins that can be read unambiguously.
  */
  const pooled: Array<{ sum: number; count: number; from: number; to: number }> = [];
  for (const b of stack) {
    const prev = pooled[pooled.length - 1];
    const sameRate = prev && prev.sum / prev.count === b.sum / b.count;
    const overlaps = prev && prev.to >= b.from;
    if (prev && (sameRate || overlaps)) {
      prev.sum += b.sum;
      prev.count += b.count;
      prev.to = Math.max(prev.to, b.to);
      continue;
    }
    pooled.push({ ...b });
  }

  const bins: CalibrationBin[] = pooled.map((b, i) => ({
    // The first bin extends to 0 and the last to 100, so every possible score
    // lands inside the map rather than off its edge.
    rawFrom: i === 0 ? 0 : b.from,
    rawTo: i === pooled.length - 1 ? 100 : b.to,
    probability: round2((b.sum / b.count) * 100),
    sampleCount: b.count,
  }));

  const map: CalibrationMap = {
    bins,
    sampleCount: samples.length,
    brierScore: 0,
    rawBrierScore: 0,
    fittedAt: new Date().toISOString(),
  };

  return {
    ...map,
    brierScore: brier(samples, (raw) => applyCalibration(map, raw).probability),
    rawBrierScore: brier(samples, (raw) => clampPct(raw)),
  };
}

/**
 * Read a probability out of a fitted map.
 *
 * Interpolated linearly between bin midpoints rather than returned as a bare step.
 * A step function is the correct *fit*, but as an output it makes the reported
 * probability jump several points when a score moves by one — two clinically
 * near-identical cases would get visibly different numbers for no reason a
 * reviewer could explain. Interpolation preserves monotonicity (bin
 * probabilities are non-decreasing, so any convex blend of neighbours is too)
 * while making the output continuous.
 */
export function applyCalibration(
  map: CalibrationMap | null,
  rawScore: number,
): { probability: number; calibrated: boolean; reason: string } {
  const raw = clampPct(rawScore);
  if (!map || map.bins.length === 0) {
    return {
      probability: raw,
      calibrated: false,
      reason: `Uncalibrated: fewer than ${MIN_CALIBRATION_SAMPLES} settled outcomes available`,
    };
  }
  if (map.bins.length === 1) {
    return {
      probability: map.bins[0].probability,
      calibrated: true,
      reason: `Calibrated on ${map.sampleCount} settled outcomes (single bin: score does not separate outcomes)`,
    };
  }

  const mids = map.bins.map((b) => (b.rawFrom + b.rawTo) / 2);
  let probability: number;

  if (raw <= mids[0]) {
    probability = map.bins[0].probability;
  } else if (raw >= mids[mids.length - 1]) {
    probability = map.bins[map.bins.length - 1].probability;
  } else {
    let i = 0;
    while (i < mids.length - 1 && raw > mids[i + 1]) i++;
    const span = mids[i + 1] - mids[i];
    const t = span <= 0 ? 0 : (raw - mids[i]) / span;
    probability =
      map.bins[i].probability + t * (map.bins[i + 1].probability - map.bins[i].probability);
  }

  return {
    probability: round2(probability),
    calibrated: true,
    reason: `Calibrated on ${map.sampleCount} settled outcomes across ${map.bins.length} bins`,
  };
}

/**
 * Expected calibration error — mean gap between confidence and observed accuracy
 * over equal-width buckets.
 *
 * Reported alongside the Brier score because the two answer different questions.
 * Brier mixes calibration and sharpness, so a model can improve it by becoming
 * more decisive while staying just as miscalibrated. ECE isolates the part that
 * matters for a number a human will read as a percentage: when it says 70, is it
 * right 70% of the time?
 */
export function expectedCalibrationError(
  samples: readonly CalibrationSample[],
  predict: (raw: number) => number,
  buckets = 10,
): number {
  if (samples.length === 0) return 0;
  const sums = Array.from({ length: buckets }, () => ({ conf: 0, hits: 0, n: 0 }));
  for (const s of samples) {
    const p = clampPct(predict(s.rawScore));
    const idx = Math.min(buckets - 1, Math.floor((p / 100) * buckets));
    sums[idx].conf += p;
    sums[idx].hits += s.approved ? 100 : 0;
    sums[idx].n += 1;
  }
  let error = 0;
  for (const b of sums) {
    if (b.n === 0) continue;
    error += (b.n / samples.length) * Math.abs(b.conf / b.n - b.hits / b.n);
  }
  return round2(error);
}

function brier(
  samples: readonly CalibrationSample[],
  predict: (raw: number) => number,
): number {
  if (samples.length === 0) return 0;
  let total = 0;
  for (const s of samples) {
    const p = clampPct(predict(s.rawScore)) / 100;
    const y = s.approved ? 1 : 0;
    total += (p - y) ** 2;
  }
  return round4(total / samples.length);
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
