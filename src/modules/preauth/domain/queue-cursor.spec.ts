import { BadRequestException } from '@nestjs/common';
import {
  QUEUE_DEFAULT_LIMIT,
  QUEUE_MAX_LIMIT,
  decodeQueueCursor,
  encodeQueueCursor,
  normalizeQueueLimit,
} from './queue-cursor';

describe('queue pagination — API Spec §3.4', () => {
  describe('limit', () => {
    it('defaults to 25 when absent or empty', () => {
      expect(normalizeQueueLimit(undefined)).toBe(QUEUE_DEFAULT_LIMIT);
      expect(normalizeQueueLimit(null)).toBe(QUEUE_DEFAULT_LIMIT);
      expect(normalizeQueueLimit('')).toBe(QUEUE_DEFAULT_LIMIT);
    });

    it('accepts a query-string number', () => {
      expect(normalizeQueueLimit('40')).toBe(40);
      expect(normalizeQueueLimit(40)).toBe(40);
    });

    it('rejects a value above the maximum rather than clamping it', () => {
      /*
        §3.4: "A value above the endpoint's maximum is rejected 400, not silently
        clamped." Clamping would hand 100 rows to a client that asked for 500 and
        let it conclude it had received everything — a silently truncated work
        queue, which is the failure mode pagination exists to prevent.
      */
      expect(() => normalizeQueueLimit(QUEUE_MAX_LIMIT + 1)).toThrow(BadRequestException);
    });

    it('rejects non-positive and non-integer values', () => {
      for (const bad of [0, -1, 2.5, 'abc']) {
        expect(() => normalizeQueueLimit(bad as never)).toThrow(BadRequestException);
      }
    });
  });

  describe('cursor', () => {
    it('round-trips a sort position', () => {
      const at = new Date('2026-08-04T10:15:00.000Z');
      const decoded = decodeQueueCursor(encodeQueueCursor(at, 'order-1'));
      expect(decoded?.updatedAt.toISOString()).toBe(at.toISOString());
      expect(decoded?.id).toBe('order-1');
    });

    it('treats an absent cursor as the first page', () => {
      expect(decodeQueueCursor(undefined)).toBeNull();
      expect(decodeQueueCursor('  ')).toBeNull();
    });

    it('rejects a malformed cursor instead of restarting silently', () => {
      /*
        The dangerous alternative is returning null — "start from page one". For a
        work queue that re-presents already-processed rows as outstanding, and the
        client has no way to notice. §3.5 states the same principle for filters:
        "a typo'd filter must never silently return unfiltered data."
      */
      expect(() => decodeQueueCursor('not-a-cursor')).toThrow(BadRequestException);
      expect(() =>
        decodeQueueCursor(Buffer.from('{"t":"nonsense"}').toString('base64url')),
      ).toThrow(BadRequestException);
    });

    it('does not leak the sort position in plain text', () => {
      // Opacity is a contract requirement (§3.4: clients "must not construct or
      // decode it"), so the shape stays ours to change without breaking callers.
      const encoded = encodeQueueCursor(new Date('2026-08-04T10:15:00Z'), 'order-1');
      expect(encoded).not.toContain('order-1');
      expect(encoded).not.toContain('2026');
    });
  });
});
