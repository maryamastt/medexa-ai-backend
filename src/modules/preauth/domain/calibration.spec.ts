import {
  MIN_CALIBRATION_SAMPLES,
  applyCalibration,
  expectedCalibrationError,
  fitIsotonic,
  type CalibrationSample,
} from './calibration';

/**
 * Calibration of the approval-likelihood score.
 *
 * The claim under test is narrow and checkable: after fitting, the number the
 * agent prints is closer to the rate at which those cases are actually approved.
 * Every case below is built from a corpus whose true approval rate is known by
 * construction, so "better calibrated" is measured rather than asserted.
 */

/**
 * A corpus where the raw score orders cases correctly but overstates them
 * systematically — the true approval rate is half the score. This is the exact
 * failure mode of a hand-weighted feature sum: useful ranking, meaningless scale.
 */
function miscalibratedCorpus(perLevel = 25): CalibrationSample[] {
  const out: CalibrationSample[] = [];
  for (let level = 5; level <= 95; level += 10) {
    const approvals = Math.round((level / 2 / 100) * perLevel);
    for (let i = 0; i < perLevel; i++) {
      out.push({ rawScore: level, approved: i < approvals });
    }
  }
  return out;
}

/** A corpus the raw score already describes correctly. */
function wellCalibratedCorpus(perLevel = 25): CalibrationSample[] {
  const out: CalibrationSample[] = [];
  for (let level = 5; level <= 95; level += 10) {
    const approvals = Math.round((level / 100) * perLevel);
    for (let i = 0; i < perLevel; i++) {
      out.push({ rawScore: level, approved: i < approvals });
    }
  }
  return out;
}

describe('the volume guard', () => {
  it('refuses to fit below the minimum sample count', () => {
    const thin = miscalibratedCorpus(1);
    expect(thin.length).toBeLessThan(MIN_CALIBRATION_SAMPLES);
    expect(fitIsotonic(thin)).toBeNull();
  });

  it('fits once there is enough settled history', () => {
    const map = fitIsotonic(miscalibratedCorpus());
    expect(map).not.toBeNull();
    expect(map!.sampleCount).toBeGreaterThanOrEqual(MIN_CALIBRATION_SAMPLES);
  });

  it('reports the raw score, labelled uncalibrated, when there is no map', () => {
    const out = applyCalibration(null, 73);
    expect(out.probability).toBe(73);
    expect(out.calibrated).toBe(false);
    expect(out.reason).toContain(String(MIN_CALIBRATION_SAMPLES));
  });
});

describe('the fit is monotone, which is the only assumption made', () => {
  const map = fitIsotonic(miscalibratedCorpus())!;

  it('produces bins whose probabilities never decrease', () => {
    for (let i = 1; i < map.bins.length; i++) {
      expect(map.bins[i].probability).toBeGreaterThanOrEqual(map.bins[i - 1].probability);
    }
  });

  it('covers the whole 0–100 range, so no score falls off the edge of the map', () => {
    expect(map.bins[0].rawFrom).toBe(0);
    expect(map.bins[map.bins.length - 1].rawTo).toBe(100);
  });

  it('never lets a higher raw score yield a lower probability', () => {
    let previous = -1;
    for (let raw = 0; raw <= 100; raw++) {
      const p = applyCalibration(map, raw).probability;
      expect(p).toBeGreaterThanOrEqual(previous);
      previous = p;
    }
  });

  it('stays inside 0–100 for every input, including nonsense ones', () => {
    for (const raw of [-50, 0, 50, 100, 150, NaN, Infinity]) {
      const p = applyCalibration(map, raw).probability;
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(100);
    }
  });
});

describe('calibration makes the number mean what it says', () => {
  const corpus = miscalibratedCorpus();
  const map = fitIsotonic(corpus)!;

  it('lowers the reported probability for a score that was overstated', () => {
    // Raw 85 in this corpus is approved ~42% of the time.
    const out = applyCalibration(map, 85);
    expect(out.calibrated).toBe(true);
    expect(out.probability).toBeLessThan(85);
    expect(out.probability).toBeGreaterThan(20);
  });

  it('improves the Brier score against the raw score', () => {
    expect(map.brierScore).toBeLessThan(map.rawBrierScore);
  });

  it('improves expected calibration error, which is the metric an operator reads', () => {
    const eceRaw = expectedCalibrationError(corpus, (raw) => raw);
    const eceCal = expectedCalibrationError(
      corpus,
      (raw) => applyCalibration(map, raw).probability,
    );
    expect(eceCal).toBeLessThan(eceRaw);
    // And the calibrated error is small in absolute terms, not merely smaller.
    expect(eceCal).toBeLessThan(5);
  });

  it('leaves an already-honest score close to where it was', () => {
    const good = wellCalibratedCorpus();
    const goodMap = fitIsotonic(good)!;
    for (const raw of [25, 55, 85]) {
      const p = applyCalibration(goodMap, raw).probability;
      expect(Math.abs(p - raw)).toBeLessThan(12);
    }
    expect(goodMap.brierScore).toBeLessThanOrEqual(goodMap.rawBrierScore);
  });
});

describe('degenerate corpora do not produce confident nonsense', () => {
  it('collapses to one bin when the score does not separate outcomes at all', () => {
    // Every case approved, at every score: the honest fit is a single constant.
    const flat: CalibrationSample[] = Array.from({ length: 300 }, (_, i) => ({
      rawScore: i % 100,
      approved: true,
    }));
    const map = fitIsotonic(flat)!;
    expect(map.bins).toHaveLength(1);
    const out = applyCalibration(map, 5);
    expect(out.probability).toBe(100);
    expect(out.reason).toContain('single bin');
  });

  it('pools a violation rather than reporting a non-monotone map', () => {
    // Low scores approved, high scores denied — the opposite of the assumption.
    const inverted: CalibrationSample[] = [
      ...Array.from({ length: 150 }, () => ({ rawScore: 10, approved: true })),
      ...Array.from({ length: 150 }, () => ({ rawScore: 90, approved: false })),
    ];
    const map = fitIsotonic(inverted)!;
    // Pooled into one bin at the overall rate: the fit refuses to claim a
    // relationship the monotonicity assumption forbids.
    expect(map.bins).toHaveLength(1);
    expect(map.bins[0].probability).toBe(50);
  });

  it('scores an empty corpus as zero error rather than NaN', () => {
    expect(expectedCalibrationError([], (raw) => raw)).toBe(0);
  });
});
