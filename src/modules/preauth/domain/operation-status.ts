import { createHash } from 'node:crypto';
import type { OperationPhase, OperationStatus } from '../../../common/contracts/api-objects';

/**
 * `OperationStatus` construction for pre-auth commands — pure core.
 *
 * ── What the API specification asks for, and what was here ─────────────────
 * The specification models agent commands as operations: the caller POSTs, gets
 * `202 Accepted` with an `OperationStatus`, and has a handle it can correlate,
 * log, and report against. `OperationStatus` exists in
 * `common/contracts/api-objects.ts` and nothing in pre-auth ever built one, so
 * `POST assess` answered `201` with a bare result and the caller had no
 * identifier for the run at all — a support question about "the assessment that
 * ran at 14:02" had no key to look anything up by.
 *
 * ── Why the phase is terminal, and why that is not a fudge ─────────────────
 * Assessment is synchronous: policy lookup, three rule layers and the document
 * gap all complete inside the request. So the honest status to return is a
 * *finished* one — `SUCCEEDED`, with `startedAt`, `completedAt` and the result
 * in the same body. Returning `QUEUED` and inviting the client to poll would be
 * a fiction: there is nothing to poll, and a client that dutifully polled would
 * be told the operation is unknown.
 *
 * That keeps the contract truthful in both directions. A client written against
 * the polling shape works today (it reads a terminal phase on the first
 * response and stops), and if assessment is later moved onto Step Functions the
 * response shape does not have to change — only the phase it carries.
 *
 * ── Why the id is derived rather than random ───────────────────────────────
 * A retried POST carrying the same `Idempotency-Key` is the *same* operation. If
 * the id were random, the idempotent replay would hand back a second identifier
 * for one run, and the two would be indistinguishable from two real runs in any
 * log that grouped by it — which is precisely what the id is for. Derived from
 * (tenant, order, key), so identical inputs give an identical handle, and it is
 * hashed rather than concatenated so no tenant id or order id is exposed in a
 * value that gets pasted into support tickets.
 *
 * Without a key the derivation falls back to a timestamp, because two deliberate
 * re-assessments of the same order genuinely *are* two operations and must not
 * collapse into one.
 */

/** Formats 32 hex characters as a uuid, so the id is shaped like every other id. */
function asUuid(hex32: string): string {
  return [
    hex32.slice(0, 8),
    hex32.slice(8, 12),
    hex32.slice(12, 16),
    hex32.slice(16, 20),
    hex32.slice(20, 32),
  ].join('-');
}

/**
 * A stable operation id for one command invocation.
 *
 * `idempotencyKey` absent → unique per call. Present → identical across retries.
 */
export function operationIdFor(input: {
  tenantId: string;
  serviceOrderId: string;
  command: string;
  idempotencyKey?: string | null;
  /** Injectable so the fallback branch is testable. */
  nonce?: string;
}): string {
  const key = input.idempotencyKey?.trim();
  const seed = key
    ? `${input.command}|${input.tenantId}|${input.serviceOrderId}|${key}`
    : `${input.command}|${input.tenantId}|${input.serviceOrderId}|${input.nonce ?? `${Date.now()}:${Math.random()}`}`;
  return asUuid(createHash('sha256').update(seed).digest('hex').slice(0, 32));
}

/**
 * Build the status for a command that has already finished.
 *
 * `startedAt` is passed in rather than defaulted so the reported duration is the
 * real one; defaulting it to "now" would make every operation appear
 * instantaneous, which is the one thing an operator reading this field is trying
 * to find out.
 */
export function completedOperation(input: {
  operationId: string;
  startedAt: Date;
  completedAt?: Date;
  phase?: Extract<OperationPhase, 'SUCCEEDED' | 'FAILED'>;
  message?: string;
  errorCode?: string;
}): OperationStatus {
  const completedAt = input.completedAt ?? new Date();
  const phase = input.phase ?? 'SUCCEEDED';
  return {
    operationId: input.operationId,
    phase,
    percentComplete: 100,
    ...(input.message ? { message: input.message } : {}),
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
    startedAt: input.startedAt.toISOString(),
    updatedAt: completedAt.toISOString(),
    completedAt: completedAt.toISOString(),
  };
}

/**
 * Honest in-flight status when work is bulkheaded off the request path (#15).
 *
 * Reports `PENDING` — API Spec §3.10's name for accepted-and-queued. The
 * previous `QUEUED` was this module's own spelling of the same state; see
 * `OperationPhase` for why one platform emitting two words for one phase is a
 * cost paid by every polling client.
 */
export function queuedOperation(input: {
  operationId: string;
  startedAt: Date;
  message?: string;
}): OperationStatus {
  return {
    operationId: input.operationId,
    phase: 'PENDING',
    percentComplete: 0,
    ...(input.message ? { message: input.message } : {}),
    startedAt: input.startedAt.toISOString(),
    updatedAt: input.startedAt.toISOString(),
  };
}

/**
 * The operation is parked at the WP-69 human-review gate.
 *
 * §3.10: *"`AWAITING_HUMAN` is a normal resting state, not a stall — it may
 * persist for hours."* `percentComplete` deliberately stays where the machine
 * work left it rather than advancing: nothing is progressing, and a bar that
 * creeps forward while a case sits in a reviewer's queue tells the operator a
 * story about throughput that is not happening.
 */
export function awaitingHumanOperation(input: {
  operationId: string;
  startedAt: Date;
  percentComplete?: number;
  message?: string;
}): OperationStatus {
  return {
    operationId: input.operationId,
    phase: 'AWAITING_HUMAN',
    percentComplete: input.percentComplete ?? 100,
    ...(input.message ? { message: input.message } : {}),
    startedAt: input.startedAt.toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function runningOperation(input: {
  operationId: string;
  startedAt: Date;
  percentComplete?: number;
  message?: string;
}): OperationStatus {
  const updatedAt = new Date();
  return {
    operationId: input.operationId,
    phase: 'RUNNING',
    percentComplete: input.percentComplete ?? 50,
    ...(input.message ? { message: input.message } : {}),
    startedAt: input.startedAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}
