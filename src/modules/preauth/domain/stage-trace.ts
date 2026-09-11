/**
 * Per-stage execution trace for one assess run.
 *
 * ── What this is for ───────────────────────────────────────────────────────
 * `assess` returns a flat aggregate — requirement, score, layers, policy. That
 * is what a *reviewer* needs. It is not what someone auditing or learning the
 * pipeline needs, because it says what was decided and not how. The console can
 * name seventeen stages but could only ever illustrate them with hand-written
 * payloads, which drift from the code the moment either changes.
 *
 * This records what each stage actually did, in order, with timings.
 *
 * ── Where it is stored ─────────────────────────────────────────────────────
 * Inside the existing `PreauthOperation.resultJson` column. That column is
 * already `Json?` and already holds the assess result, so carrying a `trace`
 * key inside it costs no migration, no new model, and no change to any typed
 * column. Readers that do not know about `trace` ignore it.
 *
 * ── The two constraints this file exists to enforce ────────────────────────
 * 1. The trace crosses the de-identification boundary. Stage 02 is where
 *    identifiers become tokens, and every stage after it must record
 *    post-tokenisation values only. A trace that helpfully captured "the inputs
 *    given" would write raw identifiers into a JSON column and quietly defeat
 *    the control the whole pipeline is built around. `redact` is applied to
 *    every payload on the way in — not as a review checklist, but as the only
 *    path by which a payload can be recorded.
 *
 * 2. Seventeen stages of unbounded JSON in one jsonb value bloats the row and
 *    slows every read of that operation. Payloads are capped, and truncation is
 *    marked explicitly: a trace that silently drops half its content is worse
 *    than one that admits it, because only the first kind gets trusted.
 */

/** Mirrors the console's stage vocabulary. SKIPPED always carries a reason. */
export type StageStatus = 'PASS' | 'BLOCKED' | 'SKIPPED' | 'FAILED';

export interface StageRecord {
  /** Two-digit stage id, matching the console's pipeline. */
  stage: string;
  /**
   * Execution index — the order this stage actually ran in, which is not the
   * order the documented pipeline lists.
   *
   * Both are true and they disagree: the durable write (15) happens before the
   * release gate (10) in the current implementation, and calibration (09) lands
   * near the end. Sorting the trace by `stage` on the way out would hide that;
   * dropping `stage` would make the trace unreadable against the documentation.
   * Carrying both lets a reader see the pipeline as designed *and* as run, and
   * makes any divergence between them visible rather than smoothed over.
   */
  seq: number;
  name: string;
  status: StageStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  payload?: Record<string, unknown>;
  /** Required on SKIPPED — a dimmed stage with no reason reads like a bug. */
  reason?: string;
  /** True when the payload was capped. Never silent. */
  truncated?: boolean;
}

/** Max serialised bytes for a single stage payload. */
export const STAGE_PAYLOAD_BUDGET = 4_096;
/** Max serialised bytes for the whole trace. */
export const TRACE_BUDGET = 64_000;

/**
 * Keys that must never appear in a trace, whatever their value. Matched
 * case-insensitively against the flattened key, so `patient.emiratesId` and
 * `emirates_id` are both caught.
 */
const FORBIDDEN_KEY = /(emirates|nationalid|passport|fullname|full_name|patientname|patient_name|membernumber|member_id|memberid|dob|dateofbirth|date_of_birth|firstname|lastname|phone|email|address|mrn)/i;

/** Emirates ID shape (784-YYYY-NNNNNNN-C), with or without separators. */
const EMIRATES_ID = /\b784[-\s]?\d{4}[-\s]?\d{7}[-\s]?\d\b/;
/** A bare 15-digit run — the same identifier with its separators stripped. */
const BARE_15_DIGITS = /\b\d{15}\b/;

const REDACTED = '[redacted]';

/**
 * Strip anything identifier-shaped, by key or by value.
 *
 * Deliberately conservative: it drops a suspicious value rather than trying to
 * decide whether this particular one is safe. A trace is a convenience; the
 * boundary is not.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth-capped]';
  if (value == null) return value;

  if (typeof value === 'string') {
    if (EMIRATES_ID.test(value) || BARE_15_DIGITS.test(value)) return REDACTED;
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => redact(v, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(k)) {
        out[k] = REDACTED;
        continue;
      }
      out[k] = redact(v, depth + 1);
    }
    return out;
  }

  // Functions, symbols, bigints — nothing a trace should carry.
  return undefined;
}

function sizeOf(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Cap a payload to the per-stage budget, keeping whole top-level keys so the
 * result stays valid JSON a reader can reason about, rather than a truncated
 * string.
 */
function cap(payload: Record<string, unknown>): {
  payload: Record<string, unknown>;
  truncated: boolean;
} {
  if (sizeOf(payload) <= STAGE_PAYLOAD_BUDGET) {
    return { payload, truncated: false };
  }
  const out: Record<string, unknown> = {};
  let dropped = 0;
  for (const [k, v] of Object.entries(payload)) {
    const candidate = { ...out, [k]: v };
    if (sizeOf(candidate) > STAGE_PAYLOAD_BUDGET) {
      dropped += 1;
      continue;
    }
    out[k] = v;
  }
  if (dropped > 0) {
    out._truncated = `${dropped} field(s) omitted to stay within the ${STAGE_PAYLOAD_BUDGET}-byte stage budget`;
  }
  return { payload: out, truncated: dropped > 0 };
}

export class StageTrace {
  private readonly records: StageRecord[] = [];
  private cursor = Date.now();

  /** Record a completed stage. */
  record(
    stage: string,
    name: string,
    status: StageStatus,
    payload?: Record<string, unknown>,
    reason?: string,
  ): void {
    const startedAt = this.cursor;
    const endedAt = Date.now();
    this.cursor = endedAt;

    let body: Record<string, unknown> | undefined;
    let truncated = false;
    if (payload) {
      const safe = redact(payload) as Record<string, unknown>;
      const capped = cap(safe);
      body = capped.payload;
      truncated = capped.truncated;
    }

    this.records.push({
      stage,
      seq: this.records.length + 1,
      name,
      status,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationMs: Math.max(0, endedAt - startedAt),
      ...(body ? { payload: body } : {}),
      ...(reason ? { reason } : {}),
      ...(truncated ? { truncated } : {}),
    });
  }

  /**
   * Record a stage that did not run, and why.
   *
   * A skipped stage with no reason is indistinguishable from a broken one, and
   * the console renders both the same way — so the reason is required by the
   * signature rather than encouraged by a comment.
   */
  skip(stage: string, name: string, reason: string): void {
    this.record(stage, name, 'SKIPPED', undefined, reason);
  }

  /** Everything recorded, in order, within the whole-trace budget. */
  toJSON(): StageRecord[] {
    const out: StageRecord[] = [];
    let total = 0;
    for (const rec of this.records) {
      const size = sizeOf(rec);
      if (total + size > TRACE_BUDGET) {
        out.push({
          stage: rec.stage,
          seq: rec.seq,
          name: rec.name,
          status: rec.status,
          startedAt: rec.startedAt,
          endedAt: rec.endedAt,
          durationMs: rec.durationMs,
          truncated: true,
          reason: `omitted: trace exceeded its ${TRACE_BUDGET}-byte budget at this stage`,
        });
        continue;
      }
      total += size;
      out.push(rec);
    }
    return out;
  }

  get length(): number {
    return this.records.length;
  }
}
