import { BadRequestException } from '@nestjs/common';

/**
 * Cursor pagination for the pre-auth work queue — API Spec §3.4. Pure core.
 *
 * ── Why a keyset cursor and not an offset ──────────────────────────────────
 * §3.4 refuses offsets outright and gives the reason: *"work queues change
 * continuously, and offsets silently skip or duplicate rows as they do."* An
 * offset names a *position in a result set*; a keyset cursor names a *row*. When
 * a new authorization is assessed while a reviewer is on page two, an offset
 * shifts every subsequent row down one — so one item is shown twice and one is
 * never shown at all. For a queue whose entries are under a regulatory clock,
 * the item that is never shown is the failure that matters: nothing reports it,
 * and the SLA breach arrives with no trace of the row having been skipped.
 *
 * ── Why the sort is tie-broken by id ───────────────────────────────────────
 * §3.4: *"Every sort is internally tie-broken by resource id, so paging cannot
 * repeat or skip rows with equal sort values."* Bulk-assessed orders share an
 * `updatedAt` to the millisecond routinely, so without the id leg the page
 * boundary falls in the middle of a group of equal timestamps and the same
 * ambiguity returns by a different route.
 *
 * ── Why the payload is opaque ──────────────────────────────────────────────
 * §3.4: *"Clients must not construct or decode it."* Base64url is encoding, not
 * protection — the point is that the shape stays ours to change. It carries no
 * identifier beyond a `service_order` uuid the caller has already been shown, so
 * it is metadata-class under §4.9 and safe in a query string, unlike anything
 * patient-identifying (§3.11: never place personal data in URL parameters).
 */

export const QUEUE_DEFAULT_LIMIT = 25;
export const QUEUE_MAX_LIMIT = 100;

export interface QueueCursor {
  updatedAt: Date;
  id: string;
}

/**
 * §3.4: *"A value above the endpoint's maximum is rejected 400, not silently
 * clamped."* Clamping would hand back a page of 100 to a client that asked for
 * 500 and let it conclude it had received everything.
 */
export function normalizeQueueLimit(raw?: number | string | null): number {
  if (raw == null || raw === '') return QUEUE_DEFAULT_LIMIT;

  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: 'limit must be a positive integer',
      details: [{ field: 'limit', issue: 'invalid', value: String(raw) }],
    });
  }
  if (n > QUEUE_MAX_LIMIT) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: `limit exceeds the maximum of ${QUEUE_MAX_LIMIT} for this endpoint`,
      details: [{ field: 'limit', issue: 'above_maximum', value: String(n) }],
    });
  }
  return n;
}

export function encodeQueueCursor(updatedAt: Date, id: string): string {
  const payload = JSON.stringify({ t: updatedAt.toISOString(), i: id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * Decode a cursor, refusing anything malformed.
 *
 * A cursor that cannot be parsed is rejected rather than ignored. Treating it as
 * "start from the beginning" would silently restart a client's pagination and
 * re-deliver rows it had already processed — for a work queue, re-presenting
 * closed work as outstanding. §3.5 makes the same point about filters: *"a
 * typo'd filter must never silently return unfiltered data."*
 */
export function decodeQueueCursor(raw?: string | null): QueueCursor | null {
  if (raw == null || raw.trim() === '') return null;

  try {
    const decoded = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as { t?: unknown; i?: unknown };

    const t = typeof decoded.t === 'string' ? new Date(decoded.t) : null;
    const i = typeof decoded.i === 'string' ? decoded.i : null;
    if (!t || Number.isNaN(t.getTime()) || !i) throw new Error('malformed');

    return { updatedAt: t, id: i };
  } catch {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message:
        'cursor is not a cursor issued by this endpoint — restart from the first page',
      details: [{ field: 'cursor', issue: 'malformed' }],
    });
  }
}
