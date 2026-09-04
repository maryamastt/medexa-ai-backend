import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DomainEventEnvelope,
  ScribeFailedPayload,
  ScribeNoteGeneratedPayload,
  makeDomainEvent,
} from '../../../common/contracts/domain-events';

type ScribeDomainEventName = 'scribe.note.generated' | 'scribe.failed';

const logger = new Logger('ScribeOutbox');

function isMissingOutboxRelation(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  if (/outbox_event/i.test(message) && /does not exist/i.test(message)) {
    return true;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P2021 = table does not exist; 42P01 = Postgres undefined_table
    if (err.code === 'P2021' || err.code === '42P01') return true;
  }
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  return code === 'P2021' || code === '42P01';
}

export async function emitScribeOutboxEvent(
  db: Prisma.TransactionClient | { outboxEvent: { create: (args: unknown) => Promise<unknown> } },
  tenantId: string,
  name: ScribeDomainEventName,
  payload: ScribeNoteGeneratedPayload | ScribeFailedPayload,
): Promise<void> {
  const event: DomainEventEnvelope<typeof payload> = makeDomainEvent(
    name,
    tenantId,
    payload,
  );
  try {
    await (
      db as {
        outboxEvent: { create: (args: unknown) => Promise<unknown> };
      }
    ).outboxEvent.create({
      data: {
        tenantId,
        topic: event.name,
        payload: event as unknown as Prisma.InputJsonValue,
        published: false,
      },
    });
  } catch (err) {
    // Local DBs may lag schema merge (OutboxEvent). Ambient SOAP/coding must
    // still complete; outbox is best-effort until the table is migrated.
    if (isMissingOutboxRelation(err)) {
      logger.warn(
        `outbox_event missing — skipped ${name} for tenant=${tenantId}. Run prisma db push/migrate to enable outbox.`,
      );
      return;
    }
    logger.warn(
      `outbox emit failed for ${name}: ${err instanceof Error ? err.message : String(err)}`,
    );
    // Never fail Ambient SOAP/coding on outbox write errors in local/dev.
    return;
  }
}
