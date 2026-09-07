import { Prisma } from '@prisma/client';
import { ensurePendingHandoffInTransaction } from './rcm-pipeline-handoff.persistence';
import { RcmPipelineHandoffStatus, wp31IdempotencyKey } from './rcm-pipeline.constants';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CASE_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ACTOR_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

describe('rcm-pipeline-handoff.persistence (WP-31)', () => {
  it('reuses existing handoff by idempotency key inside transaction', async () => {
    const rows: Record<string, unknown>[] = [];
    const tx = {
      rcmPipelineHandoff: {
        findFirst: async ({ where }: { where: { idempotencyKey: string } }) =>
          rows.find((row) => row.idempotencyKey === where.idempotencyKey) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: 'handoff-1', ...data };
          rows.push(row);
          return row;
        },
      },
      auditEvent: {
        findFirst: async () => null,
        create: async () => ({}),
      },
    } as unknown as Prisma.TransactionClient;

    const first = await ensurePendingHandoffInTransaction(tx, {
      tenantId: TENANT_A,
      caseId: CASE_ID,
      consultationNoteId: NOTE_ID,
      actorId: ACTOR_ID,
    });
    const second = await ensurePendingHandoffInTransaction(tx, {
      tenantId: TENANT_A,
      caseId: CASE_ID,
      consultationNoteId: NOTE_ID,
      actorId: ACTOR_ID,
    });

    expect(rows).toHaveLength(1);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(second.idempotencyKey).toBe(wp31IdempotencyKey(TENANT_A, CASE_ID));
    expect(second.status).toBe(RcmPipelineHandoffStatus.PENDING);
  });
});
