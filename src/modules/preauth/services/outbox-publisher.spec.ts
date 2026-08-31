import { OutboxPublisher } from './outbox-publisher.service';

/**
 * The outbox is only worth having if an undelivered event stays undelivered.
 * These cases pin the two properties that give it that value: a row is marked
 * published only after SQS really accepted it, and per-tenant order is preserved.
 */

interface Row {
  id: string;
  tenantId: string;
  topic: string;
  payload: unknown;
  published: boolean;
  createdAt: Date;
}

function rows(n: number, tenantId = 't1'): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `e${i}`,
    tenantId,
    topic: 'preauth.agent.demoted',
    payload: { i },
    published: false,
    createdAt: new Date(1_700_000_000_000 + i * 1000),
  }));
}

function harness(initial: Row[], sqsBehaviour: (body: any) => { stub: boolean }) {
  const store = [...initial];
  const sent: any[] = [];
  let lastQuery: any;

  const prisma = {
    enabled: true,
    runWithTenant: (_scope: unknown, fn: () => Promise<unknown>) => fn(),
    db: {
      outboxEvent: {
        findMany: async (q: any) => {
          lastQuery = q;
          return store.filter((r) => !r.published).slice(0, q.take);
        },
        update: async ({ where, data }: any) => {
          const row = store.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      },
    },
  };

  const sqs = {
    enqueueAgentTask: async (body: any) => {
      sent.push(body);
      return sqsBehaviour(body);
    },
  };

  return {
    publisher: new OutboxPublisher(prisma as never, sqs as never),
    store,
    sent,
    query: () => lastQuery,
  };
}

describe('OutboxPublisher', () => {
  it('publishes and marks each accepted event', async () => {
    const h = harness(rows(3), () => ({ stub: false }));
    const out = await h.publisher.drainTenant('t1');
    expect(out).toEqual({ published: 3, failed: 0, skipped: false });
    expect(h.store.every((r) => r.published)).toBe(true);
  });

  it('leaves a row unpublished when the send only produced a stub, so it is retried rather than lost', async () => {
    const h = harness(rows(2), () => ({ stub: true }));
    const out = await h.publisher.drainTenant('t1');
    expect(out.published).toBe(0);
    expect(out.failed).toBe(2);
    expect(h.store.some((r) => r.published)).toBe(false);
  });

  it('retains only the events that actually failed', async () => {
    const h = harness(rows(3), (body) => ({ stub: body.eventId === 'e1' }));
    const out = await h.publisher.drainTenant('t1');
    expect(out).toEqual({ published: 2, failed: 1, skipped: false });
    expect(h.store.find((r) => r.id === 'e1')!.published).toBe(false);
  });

  it('carries the row id as a deduplication key, because delivery is at-least-once', async () => {
    const h = harness(rows(1), () => ({ stub: false }));
    await h.publisher.drainTenant('t1');
    expect(h.sent[0].eventId).toBe('e0');
    expect(h.sent[0].topic).toBe('preauth.agent.demoted');
    expect(typeof h.sent[0].occurredAt).toBe('string');
  });

  it('drains oldest first and within a bounded batch', async () => {
    const h = harness(rows(2), () => ({ stub: false }));
    await h.publisher.drainTenant('t1');
    expect(h.query().orderBy).toEqual({ createdAt: 'asc' });
    expect(h.query().take).toBe(OutboxPublisher.BATCH_SIZE);
    expect(h.sent.map((s) => s.eventId)).toEqual(['e0', 'e1']);
  });

  it('is a no-op rather than a crash when there is no database or no queue client', async () => {
    await expect(new OutboxPublisher().drainTenant('t1')).resolves.toEqual({
      published: 0,
      failed: 0,
      skipped: true,
    });
  });
});
