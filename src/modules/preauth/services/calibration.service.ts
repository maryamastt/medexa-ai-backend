import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  MIN_CALIBRATION_SAMPLES,
  applyCalibration,
  expectedCalibrationError,
  fitIsotonic,
  type CalibrationMap,
  type CalibrationSample,
} from '../domain/calibration';

/**
 * Fits and serves the approval-likelihood calibration map.
 *
 * ── Where the training data comes from ─────────────────────────────────────
 * Nowhere new. `authorization_request` already stores `approval_likelihood` — the
 * score the agent produced — and `payer_decision`, which the payer later settled.
 * That pair is exactly a (prediction, outcome) sample, so calibration needs no new
 * table, no new column and no new write path: it is fitted from the record the
 * module was already keeping. Rows still `Pending` are excluded, because an
 * unsettled case is not yet an outcome.
 *
 * ── Why the fit is cached with a TTL rather than recomputed ────────────────
 * The fit is O(n log n) over every settled request a tenant has ever had, and the
 * answer changes only as slowly as payers respond. Recomputing it per assessment
 * would put a full-table scan on the hot path to move a number by a fraction of a
 * point. Cached in process, per tenant, for an hour.
 *
 * ── Failure behaviour ──────────────────────────────────────────────────────
 * Every failure path returns the raw score labelled `calibrated: false`. No
 * database, too few samples, a query error, the feature switched off — all yield
 * the number the agent would have reported anyway, and say so. Calibration can
 * therefore be disabled or broken without changing any determination, which is
 * the property that makes it safe to ship: it is a relabelling of a number, never
 * an input to a gate.
 */
@Injectable()
export class CalibrationService {
  private readonly logger = new Logger(CalibrationService.name);

  /** Refit at most hourly per tenant; payer decisions do not arrive faster. */
  static readonly CACHE_TTL_MS = 60 * 60 * 1000;

  private readonly cache = new Map<string, { map: CalibrationMap | null; at: number }>();

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private get enabled(): boolean {
    // Defaults to on; an operator can switch it off without a deploy, and the
    // fallback is the pre-existing raw score.
    return this.config?.get<boolean>('preauth.calibrationEnabled') !== false;
  }

  /**
   * Calibrate one raw score.
   *
   * Returns the raw value unchanged whenever it cannot honestly do better, always
   * with a reason a caller can surface. Never throws.
   */
  async calibrate(
    tenantId: string,
    rawScore: number,
  ): Promise<{
    probability: number;
    calibrated: boolean;
    reason: string;
    rawScore: number;
  }> {
    if (!this.enabled) {
      return {
        probability: clamp(rawScore),
        calibrated: false,
        reason: 'Calibration disabled by configuration; raw feature score reported',
        rawScore: clamp(rawScore),
      };
    }
    const map = await this.mapFor(tenantId);
    const out = applyCalibration(map, rawScore);
    return { ...out, rawScore: clamp(rawScore) };
  }

  /**
   * The fitted map for a tenant, or null when one cannot be fitted.
   *
   * A null fit is cached too. Otherwise a tenant below the sample threshold would
   * re-run the query on every single assessment, which is the case where the query
   * is least worth running.
   */
  async mapFor(tenantId: string): Promise<CalibrationMap | null> {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < CalibrationService.CACHE_TTL_MS) return hit.map;

    const map = await this.fit(tenantId);
    this.cache.set(tenantId, { map, at: Date.now() });
    return map;
  }

  /** Drop the cached fit — used after a bulk backfill, and by tests. */
  invalidate(tenantId?: string): void {
    if (tenantId) this.cache.delete(tenantId);
    else this.cache.clear();
  }

  /**
   * Reliability report for an operator: is the number we print actually true?
   *
   * Exposes both metrics deliberately. A fall in Brier score alone can come from
   * the model becoming more decisive rather than more honest; the ECE pair is what
   * shows whether "70%" now means 70%.
   */
  async report(tenantId: string): Promise<{
    calibrated: boolean;
    sampleCount: number;
    bins: number;
    brierScore: number | null;
    rawBrierScore: number | null;
    eceCalibrated: number | null;
    eceRaw: number | null;
    minimumSamples: number;
  }> {
    const samples = await this.samples(tenantId);
    const map = await this.mapFor(tenantId);
    return {
      calibrated: map !== null,
      sampleCount: samples.length,
      bins: map?.bins.length ?? 0,
      brierScore: map?.brierScore ?? null,
      rawBrierScore: map?.rawBrierScore ?? null,
      eceCalibrated: map
        ? expectedCalibrationError(samples, (raw) => applyCalibration(map, raw).probability)
        : null,
      eceRaw: samples.length > 0 ? expectedCalibrationError(samples, (raw) => raw) : null,
      minimumSamples: MIN_CALIBRATION_SAMPLES,
    };
  }

  private async fit(tenantId: string): Promise<CalibrationMap | null> {
    const samples = await this.samples(tenantId);
    if (samples.length < MIN_CALIBRATION_SAMPLES) return null;
    const map = fitIsotonic(samples);
    if (map) {
      this.logger.log(
        `Calibration fitted tenant=${tenantId} n=${map.sampleCount} bins=${map.bins.length} ` +
          `brier=${map.brierScore} (raw ${map.rawBrierScore})`,
      );
    }
    return map;
  }

  private async samples(tenantId: string): Promise<CalibrationSample[]> {
    if (!this.prisma?.enabled) return [];
    try {
      const rows = await this.prisma.db.authorizationRequest.findMany({
        where: {
          tenantId,
          deletedAt: null,
          // A score is required to be a prediction, and a settled decision is
          // required to be an outcome.
          approvalLikelihood: { not: null },
          payerDecision: { in: ['Approved', 'Denied'] },
        },
        select: { approvalLikelihood: true, payerDecision: true },
      });
      return rows.map((r) => ({
        rawScore: r.approvalLikelihood ?? 0,
        approved: r.payerDecision === 'Approved',
      }));
    } catch (err) {
      // A calibration that cannot be fitted must degrade to the raw score, never
      // fail the assessment that asked for it.
      this.logger.warn(
        `Calibration samples unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }
}

function clamp(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}
