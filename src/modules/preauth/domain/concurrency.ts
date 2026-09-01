/**
 * Optimistic concurrency for pre-auth state transitions — pure core.
 *
 * ── The defect this addresses ──────────────────────────────────────────────
 * Every mutating pre-auth handler reads the AuthorizationRequest, checks whether
 * the transition is legal against what it read, and then writes by primary key.
 * Between the read and the write, nothing holds the row. Two reviewers with the
 * same case open both pass `canTransitionPayerDecision`, both write, and the
 * second silently overwrites the first: one reviewer's decision disappears with
 * no error anywhere. The same window exists between a re-assessment and a
 * decision ingest, where the loser is not a duplicate but a *different* verdict.
 *
 * The fix has two halves and needs both:
 *   1. A precondition the *client* states — `If-Match` — so a caller acting on a
 *      representation they read a minute ago is told the world moved instead of
 *      being allowed to act on stale text.
 *   2. A compare-and-swap on `version` in the write itself, so even two callers
 *      who each pass the precondition cannot both land. (1) alone is a
 *      time-of-check-to-time-of-use bug wearing a header.
 *
 * ── Why the ETag is the version, not the uuid ──────────────────────────────
 * `authorization_request` carries both `version` and a uuid `e_tag`. The repo
 * already established the integer-version form in `encounters.service.ts`, and a
 * second, differently-shaped concurrency token on a neighbouring resource is a
 * defect waiting for a client to guess wrong. One pattern, mirrored.
 *
 * ── Why absent If-Match is permitted ───────────────────────────────────────
 * These routes are already live and already called. Making the header mandatory
 * would 400 every existing caller on deploy — a breaking change to other work
 * packages' clients, which is exactly what this sprint may not do. So: absent is
 * accepted and behaves as before; present is *honoured strictly*. That is purely
 * additive, and the compare-and-swap protects the row either way.
 */

/** The ETag value to return for a given row version. */
export function formatETag(version: number): string {
  return `"${version}"`;
}

/** Raised for a malformed header; mapped to 422 by the caller. */
export class MalformedIfMatchError extends Error {
  constructor(readonly raw: string) {
    super(`Invalid If-Match value: ${raw}`);
  }
}

/** Raised when header and body disagree; mapped to 422 by the caller. */
export class ConflictingPreconditionError extends Error {
  constructor(
    readonly fromHeader: number,
    readonly fromBody: number,
  ) {
    super(
      `If-Match ${fromHeader} contradicts expectedVersion ${fromBody} — send one precondition, not two`,
    );
  }
}

/**
 * Parse an `If-Match` header into a row version.
 *
 * Returns null when the header is absent or empty — "no precondition stated" is
 * a distinct answer from "precondition that cannot be met", and conflating them
 * would either break existing callers or silently accept `If-Match: garbage` as
 * permission to write.
 *
 * `*` is accepted as null: RFC 9110 defines it as "any current representation",
 * which for a row that must already exist is no constraint at all.
 */
export function parseIfMatch(raw?: string | null): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (trimmed === '*') return null;

  // Weak validators and quotes are both legal on the wire; the version inside
  // them is what we compare.
  const cleaned = trimmed.replace(/^W\//i, '').replace(/"/g, '').trim();
  const n = Number(cleaned);
  if (!Number.isInteger(n) || n < 1) throw new MalformedIfMatchError(raw);
  return n;
}

/**
 * Reconcile the header precondition with the body's `expectedVersion`.
 *
 * The body field predates the header on `review`, so both must keep working.
 * Agreement collapses to one value; disagreement is refused rather than resolved
 * by precedence — a client sending two different versions has a bug, and picking
 * one for them would let it write against a version it did not intend.
 */
export function reconcilePrecondition(
  ifMatch?: string | null,
  expectedVersion?: number | null,
): number | null {
  const fromHeader = parseIfMatch(ifMatch);
  const fromBody =
    expectedVersion == null || !Number.isInteger(expectedVersion) ? null : expectedVersion;

  if (fromHeader != null && fromBody != null) {
    if (fromHeader !== fromBody) throw new ConflictingPreconditionError(fromHeader, fromBody);
    return fromHeader;
  }
  return fromHeader ?? fromBody;
}

/**
 * True when a stated precondition does not match the row that was read.
 *
 * Null expectation is always satisfiable — see the header-optional rationale.
 */
export function isStale(currentVersion: number, expected: number | null): boolean {
  return expected != null && expected !== currentVersion;
}

/** The message a stale caller gets: what they held, what is current, what to do. */
export function staleMessage(resource: string, currentVersion: number, expected: number): string {
  return (
    `${resource} has moved on (you hold v${expected}, current is v${currentVersion}). ` +
    `Re-read before deciding.`
  );
}

/**
 * True when a Prisma failure is the compare-and-swap losing rather than a fault.
 *
 * P2025 is "record to update not found". Because the CAS narrows the update by
 * `version` as well as `id`, and the row's existence was established by the read
 * immediately before, a P2025 here means another writer bumped the version
 * first. That is a 409, not a 404 and certainly not a 500 — but it is only safe
 * to read it that way in a write that was deliberately narrowed, which is why
 * this predicate lives next to the CAS rather than in a global filter.
 */
export function isCasLoss(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'P2025'
  );
}
