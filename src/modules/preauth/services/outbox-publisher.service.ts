import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { SqsClient } from '../../../infrastructure/queue/sqs.client';
import { tenantAls } from '../../../common/tenancy/tenant-context';

/**
 * Transactional-outbox publisher for pre-auth domain events.
 *
 * ── Why an outbox at all ───────────────────────────────────────────────────
 * A demotion is decided and persisted inside the same transaction as the
 * comparison that caused it. Sending to SQS from that transaction would couple a
 * safety decision to a network call: if the send fails the transaction rolls
 * back, and an agent that should have lost authority keeps it because a queue was
 * unreachable. Writing an `outbox_event` row instead makes the notification a
 * consequence of the committed decision rather than a precondition for it.
 *
 * ── Delivery semantics ─────────────────────────────────────────────────────
 * At-least-once, deliberately. `published` is flipped only after SQS accepts the
 * message, so a crash between the two redelivers rather than drops — the failure
 * this system cannot tolerate is a demotion nobody hears about, not one they hear
 * about twice. Consumers must therefore be idempotent, and the row `id` is
 * carried in the body as the deduplication key for them to do it with.
 *
 * ── Why it opens its own tenant scope ──────────────────────────────────────
 * `outbox_event` is under RLS as of `20260827120000_rls_preauth_tables`, and
 * `PrismaService.db` fails closed without an AsyncLocalStorage tenant store. A
 * publisher has no request and no interceptor, so it must open the scope itself —
 * the same reasoning as `PreauthActivityWorker.runActivity`. Rows are read
 * per-tenant for that reason: one scope cannot legally see another tenant's rows,
 * and pretending otherwise by using the raw client would put the publisher
 * outside the isolation guarantee the rest of the module is inside.
 */
@Injectable()
export class OutboxPublisher {
  private readonly logger = new Logger(OutboxPublisher.name);

  /** Bounded so one tenant's backlog cannot monopolise a drain cycle. */
  static readonly BATCH_SIZE = 100;

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly sqs?: SqsClient,
  ) {}

  /**
   * Publish one tenant's unpublished events, oldest first.
   *
   * Ordering matters for a demotion followed by a promotion: delivered out of
   * order, a consumer would end up believing the agent still holds authority it
   * lost. `createdAt ASC` with a bounded batch preserves per-tenant order.
   */
  async drainTenant(tenantId: string): Promise<{
    published: number;
    failed: number;
    skipped: boolean;
  }> {
    if (!this.prisma?.enabled || !this.sqs) {
      return { published: 0, failed: 0, skipped: true };
    }

    const run = async () => {
      const rows = await this.prisma!.db.outboxEvent.findMany({
        where: { published: false },
        orderBy: { createdAt: 'asc' },
        take: OutboxPublisher.BATCH_SIZE,
      });

      let published = 0;
      let failed = 0;

      for (const row of rows) {
        const result = await this.sqs!.enqueueAgentTask({
          // The row id is the consumer's deduplication key — see the
          // at-least-once note above.
          eventId: row.id,
          tenantId: row.tenantId,
          topic: row.topic,
          occurredAt: row.createdAt.toISOString(),
          payload: row.payload,
        });

        /*
          `enqueueAgentTask` degrades to a stub rather than throwing when no queue
          URL is configured or the send fails. Only a real, non-stub acceptance is
          allowed to mark the row published: treating a stub as delivery would
          silently discard every event in a local or misconfigured environment,
          which is the exact failure the outbox exists to prevent.
        */
        if (result.stub) {
          failed += 1;
          continue;
        }

        await this.prisma!.db.outboxEvent.update({
          where: { id: row.id },
          data: { published: true },
        });
        published += 1;
      }

      if (failed > 0) {
        this.logger.warn(
          `Outbox drain tenant=${tenantId} published=${published} retained=${failed} (left unpublished for retry)`,
        );
      } else if (published > 0) {
        this.logger.log(`Outbox drain tenant=${tenantId} published=${published}`);
      }

      return { published, failed, skipped: false };
    };

    // Reuse an existing scope rather than nesting a second transaction inside the
    // request's own — nesting would deadlock against the same connection.
    const existing = tenantAls.getStore();
    if (existing?.tenantId === tenantId) return run();
    return this.prisma.runWithTenant({ tenantId, role: 'service' }, run);
  }
}
