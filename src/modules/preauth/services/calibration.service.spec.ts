import { CalibrationService } from './calibration.service';

/**
 * The service wrapper around the calibration core.
 *
 * The domain fit is covered in `domain/calibration.spec.ts`. What matters here is
 * the property that makes the feature safe to ship: **every** failure path
 * returns the raw score labelled `calibrated: false`. No database, feature off,
 * too few outcomes, a query that throws — none of them may change a number the
 * agent would otherwise have reported, and none may throw into the assessment
 * that asked.
 */

function fakePrisma(rows: Array<{ approvalLikelihood: number | null; payerDecision: string }>) {
  return {
    enabled: true,
    db: {
      authorizationRequest: {
        findMany: jest.fn().mockResolvedValue(rows),
      },
    },
  } as any;
}

/** 250 settled outcomes whose true approval rate is half the raw score. */
function corpusRows() {
  const rows: Array<{ approvalLikelihood: number; payerDecision: string }> = [];
  for (let level = 5; level <= 95; level += 10) {
    const approvals = Math.round((level / 2 / 100) * 25);
    for (let i = 0; i < 25; i++) {
      rows.push({
        approvalLikelihood: level,
        payerDecision: i < approvals ? 'Approved' : 'Denied',
      });
    }
  }
  return rows;
}

describe('degrading to the raw score', () => {
  it('reports the raw score when there is no database', async () => {
    const svc = new CalibrationService();
    const out = await svc.calibrate('t1', 73);
    expect(out).toMatchObject({ probability: 73, calibrated: false, rawScore: 73 });
  });

  it('reports the raw score when calibration is switched off', async () => {
    const config = { get: () => false } as any;
    const svc = new CalibrationService(fakePrisma(corpusRows()), config);
    const out = await svc.calibrate('t1', 73);
    expect(out.calibrated).toBe(false);
    expect(out.probability).toBe(73);
    expect(out.reason).toContain('disabled');
  });

  it('reports the raw score when there are too few settled outcomes', async () => {
    const svc = new CalibrationService(
      fakePrisma([{ approvalLikelihood: 80, payerDecision: 'Approved' }]),
    );
    const out = await svc.calibrate('t1', 80);
    expect(out.calibrated).toBe(false);
    expect(out.probability).toBe(80);
  });

  it('reports the raw score, without throwing, when the query fails', async () => {
    // The assessment must survive a broken calibration query; the alternative is
    // a determination lost to a reporting feature.
    const prisma = {
      enabled: true,
      db: { authorizationRequest: { findMany: jest.fn().mockRejectedValue(new Error('boom')) } },
    } as any;
    const svc = new CalibrationService(prisma);
    await expect(svc.calibrate('t1', 61)).resolves.toMatchObject({
      probability: 61,
      calibrated: false,
    });
  });

  it('clamps a nonsensical raw score instead of propagating it', async () => {
    const svc = new CalibrationService();
    expect((await svc.calibrate('t1', 999)).probability).toBe(100);
    expect((await svc.calibrate('t1', -5)).probability).toBe(0);
    expect((await svc.calibrate('t1', NaN)).probability).toBe(0);
  });
});

describe('calibrating from settled history', () => {
  it('lowers an overstated score and says what it was fitted on', async () => {
    const svc = new CalibrationService(fakePrisma(corpusRows()));
    const out = await svc.calibrate('t1', 85);
    expect(out.calibrated).toBe(true);
    expect(out.probability).toBeLessThan(85);
    expect(out.rawScore).toBe(85);
    expect(out.reason).toContain('250');
  });

  it('always returns the raw score alongside, so neither has to be inferred', async () => {
    const svc = new CalibrationService(fakePrisma(corpusRows()));
    const out = await svc.calibrate('t1', 40);
    expect(out.rawScore).toBe(40);
  });

  it('queries once per tenant within the cache window', async () => {
    const prisma = fakePrisma(corpusRows());
    const svc = new CalibrationService(prisma);
    await svc.calibrate('t1', 50);
    await svc.calibrate('t1', 60);
    await svc.calibrate('t1', 70);
    expect(prisma.db.authorizationRequest.findMany).toHaveBeenCalledTimes(1);
  });

  it('caches a null fit too, so a thin tenant does not re-query per assessment', async () => {
    const prisma = fakePrisma([{ approvalLikelihood: 80, payerDecision: 'Approved' }]);
    const svc = new CalibrationService(prisma);
    await svc.calibrate('t1', 50);
    await svc.calibrate('t1', 50);
    expect(prisma.db.authorizationRequest.findMany).toHaveBeenCalledTimes(1);
  });

  it('refits after invalidation, which is what a backfill needs', async () => {
    const prisma = fakePrisma(corpusRows());
    const svc = new CalibrationService(prisma);
    await svc.calibrate('t1', 50);
    svc.invalidate('t1');
    await svc.calibrate('t1', 50);
    expect(prisma.db.authorizationRequest.findMany).toHaveBeenCalledTimes(2);
  });

  it('keeps tenants separate', async () => {
    const prisma = fakePrisma(corpusRows());
    const svc = new CalibrationService(prisma);
    await svc.calibrate('t1', 50);
    await svc.calibrate('t2', 50);
    expect(prisma.db.authorizationRequest.findMany).toHaveBeenCalledTimes(2);
  });

  it('only trains on settled decisions', async () => {
    const prisma = fakePrisma(corpusRows());
    const svc = new CalibrationService(prisma);
    await svc.calibrate('t1', 50);
    const where = prisma.db.authorizationRequest.findMany.mock.calls[0][0].where;
    expect(where.payerDecision).toEqual({ in: ['Approved', 'Denied'] });
    expect(where.approvalLikelihood).toEqual({ not: null });
    expect(where.deletedAt).toBeNull();
    expect(where.tenantId).toBe('t1');
  });
});

describe('the operator report', () => {
  it('shows both reliability metrics improving over the raw score', async () => {
    const svc = new CalibrationService(fakePrisma(corpusRows()));
    const r = await svc.report('t1');
    expect(r.calibrated).toBe(true);
    expect(r.sampleCount).toBe(250);
    expect(r.brierScore!).toBeLessThan(r.rawBrierScore!);
    // ECE is the one an operator reads: does "70%" mean 70%?
    expect(r.eceCalibrated!).toBeLessThan(r.eceRaw!);
  });

  it('reports honestly that nothing is fitted when there is no history', async () => {
    const svc = new CalibrationService();
    const r = await svc.report('t1');
    expect(r).toMatchObject({ calibrated: false, sampleCount: 0, bins: 0, brierScore: null });
    expect(r.minimumSamples).toBeGreaterThan(0);
  });
});
