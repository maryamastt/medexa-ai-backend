import { completedOperation, operationIdFor } from './operation-status';

/**
 * Operation handles for pre-auth commands.
 *
 * Two properties carry the weight: a retry under the same Idempotency-Key must
 * report the *same* operation (otherwise the id cannot be used to group a run),
 * and a deliberate second run must report a *different* one (otherwise two real
 * assessments are indistinguishable). Everything else here guards the id from
 * leaking the identifiers it is derived from.
 */

const base = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  serviceOrderId: '22222222-2222-2222-2222-222222222222',
  command: 'preauth.assess',
};

describe('operationIdFor', () => {
  it('is stable across retries carrying the same idempotency key', () => {
    const a = operationIdFor({ ...base, idempotencyKey: 'k-1' });
    const b = operationIdFor({ ...base, idempotencyKey: 'k-1' });
    expect(a).toBe(b);
  });

  it('ignores surrounding whitespace in the key, as a proxy would add it', () => {
    expect(operationIdFor({ ...base, idempotencyKey: ' k-1 ' })).toBe(
      operationIdFor({ ...base, idempotencyKey: 'k-1' }),
    );
  });

  it('differs for a different key, order, tenant, or command', () => {
    const ref = operationIdFor({ ...base, idempotencyKey: 'k-1' });
    expect(operationIdFor({ ...base, idempotencyKey: 'k-2' })).not.toBe(ref);
    expect(
      operationIdFor({ ...base, serviceOrderId: '33333333-3333-3333-3333-333333333333', idempotencyKey: 'k-1' }),
    ).not.toBe(ref);
    expect(
      operationIdFor({ ...base, tenantId: '44444444-4444-4444-4444-444444444444', idempotencyKey: 'k-1' }),
    ).not.toBe(ref);
    expect(operationIdFor({ ...base, command: 'preauth.submit', idempotencyKey: 'k-1' })).not.toBe(ref);
  });

  it('is unique per call when no key is supplied, because two runs are two operations', () => {
    const ids = new Set(
      Array.from({ length: 50 }, (_, i) => operationIdFor({ ...base, nonce: `n${i}` })),
    );
    expect(ids.size).toBe(50);
  });

  it('is uuid-shaped, so it fits every id field a client already has', () => {
    expect(operationIdFor({ ...base, idempotencyKey: 'k-1' })).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('does not embed the tenant or order id it was derived from', () => {
    // The id gets pasted into support tickets and logs; it must not carry
    // identifiers back out with it.
    const id = operationIdFor({ ...base, idempotencyKey: 'k-1' });
    expect(id).not.toContain('1111');
    expect(id).not.toContain('2222');
  });
});

describe('completedOperation', () => {
  const startedAt = new Date('2026-08-27T10:00:00.000Z');
  const completedAt = new Date('2026-08-27T10:00:02.500Z');

  it('reports a terminal, complete phase for work that has already finished', () => {
    const op = completedOperation({ operationId: 'op-1', startedAt, completedAt });
    expect(op.phase).toBe('SUCCEEDED');
    expect(op.percentComplete).toBe(100);
    expect(op.completedAt).toBe(completedAt.toISOString());
  });

  it('preserves the real start time, so the duration is not reported as zero', () => {
    const op = completedOperation({ operationId: 'op-1', startedAt, completedAt });
    expect(op.startedAt).toBe(startedAt.toISOString());
    expect(new Date(op.completedAt!).getTime() - new Date(op.startedAt).getTime()).toBe(2500);
  });

  it('carries a failure phase and code when one is given', () => {
    const op = completedOperation({
      operationId: 'op-1',
      startedAt,
      completedAt,
      phase: 'FAILED',
      errorCode: 'POLICY_UNAVAILABLE',
      message: 'no policy row',
    });
    expect(op.phase).toBe('FAILED');
    expect(op.errorCode).toBe('POLICY_UNAVAILABLE');
    expect(op.message).toBe('no policy row');
  });

  it('omits optional fields rather than emitting undefined ones', () => {
    const op = completedOperation({ operationId: 'op-1', startedAt, completedAt });
    expect('message' in op).toBe(false);
    expect('errorCode' in op).toBe(false);
  });

  it('emits ISO-8601 timestamps', () => {
    const op = completedOperation({ operationId: 'op-1', startedAt });
    for (const t of [op.startedAt, op.updatedAt, op.completedAt!]) {
      expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
  });
});
