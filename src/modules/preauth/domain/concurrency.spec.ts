import {
  ConflictingPreconditionError,
  MalformedIfMatchError,
  formatETag,
  isCasLoss,
  isStale,
  parseIfMatch,
  reconcilePrecondition,
  staleMessage,
} from './concurrency';

/**
 * Optimistic concurrency preconditions.
 *
 * The distinction every case here defends is three-valued: a precondition can be
 * *absent* (write, as before), *stated and met* (write), or *stated and unmet*
 * (refuse). Collapsing absent into unmet breaks live callers; collapsing
 * malformed into absent turns a client bug into a silent overwrite.
 */

describe('parseIfMatch', () => {
  it('reads a bare version', () => {
    expect(parseIfMatch('7')).toBe(7);
  });

  it('reads the quoted and weak forms that are legal on the wire', () => {
    expect(parseIfMatch('"7"')).toBe(7);
    expect(parseIfMatch('W/"7"')).toBe(7);
    expect(parseIfMatch('w/"7"')).toBe(7);
    expect(parseIfMatch('  "7"  ')).toBe(7);
  });

  it('treats absent and empty as no precondition, not as a failed one', () => {
    expect(parseIfMatch(undefined)).toBeNull();
    expect(parseIfMatch(null)).toBeNull();
    expect(parseIfMatch('')).toBeNull();
    expect(parseIfMatch('   ')).toBeNull();
  });

  it('treats * as no precondition, since the row must already exist anyway', () => {
    expect(parseIfMatch('*')).toBeNull();
  });

  it('refuses a malformed validator rather than silently ignoring it', () => {
    // The dangerous case: if garbage parsed as "no precondition", a buggy client
    // would get its write accepted and never learn it had lost concurrency
    // protection entirely.
    for (const bad of ['abc', '"abc"', '0', '-3', '1.5', 'NaN', '7,8']) {
      expect(() => parseIfMatch(bad)).toThrow(MalformedIfMatchError);
    }
  });

  it('rejects version 0, because a row starts at 1', () => {
    expect(() => parseIfMatch('0')).toThrow(MalformedIfMatchError);
  });
});

describe('reconcilePrecondition', () => {
  it('uses the header when only the header is present', () => {
    expect(reconcilePrecondition('"4"', undefined)).toBe(4);
  });

  it('uses the body field when only the body is present, so older clients keep working', () => {
    expect(reconcilePrecondition(undefined, 4)).toBe(4);
  });

  it('collapses agreement to one value', () => {
    expect(reconcilePrecondition('W/"4"', 4)).toBe(4);
  });

  it('refuses disagreement rather than picking a winner', () => {
    // A client that sends two different versions has a bug; resolving it by
    // precedence would let the write land against a version it did not intend.
    expect(() => reconcilePrecondition('"4"', 5)).toThrow(ConflictingPreconditionError);
  });

  it('is null when neither is stated', () => {
    expect(reconcilePrecondition(undefined, undefined)).toBeNull();
    expect(reconcilePrecondition(null, null)).toBeNull();
  });

  it('ignores a non-integer body value instead of trusting it', () => {
    expect(reconcilePrecondition(undefined, 1.5 as number)).toBeNull();
  });
});

describe('isStale', () => {
  it('is false when no precondition was stated', () => {
    expect(isStale(9, null)).toBe(false);
  });

  it('is false on an exact match', () => {
    expect(isStale(9, 9)).toBe(false);
  });

  it('is true for an older version the caller still holds', () => {
    expect(isStale(9, 8)).toBe(true);
  });

  it('is true for a version ahead of the row, which cannot be a real read', () => {
    expect(isStale(9, 10)).toBe(true);
  });
});

describe('the response and error surface', () => {
  it('formats an ETag as a quoted validator', () => {
    expect(formatETag(3)).toBe('"3"');
  });

  it('round-trips its own ETag', () => {
    expect(parseIfMatch(formatETag(12))).toBe(12);
  });

  it('tells a stale caller both versions and what to do next', () => {
    const msg = staleMessage('Assessment', 9, 8);
    expect(msg).toContain('v8');
    expect(msg).toContain('v9');
    expect(msg).toContain('Re-read');
  });
});

describe('isCasLoss', () => {
  it('recognises the Prisma code for a narrowed update matching nothing', () => {
    expect(isCasLoss({ code: 'P2025' })).toBe(true);
  });

  it('does not swallow other failures as concurrency losses', () => {
    // Reporting a genuine fault as 409 "try again" would send a client into a
    // retry loop against a broken write.
    expect(isCasLoss({ code: 'P2002' })).toBe(false);
    expect(isCasLoss(new Error('connection reset'))).toBe(false);
    expect(isCasLoss(null)).toBe(false);
    expect(isCasLoss(undefined)).toBe(false);
    expect(isCasLoss('P2025')).toBe(false);
  });
});
