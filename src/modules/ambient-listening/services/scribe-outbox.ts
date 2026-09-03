import { Prisma } from '@prisma/client';
import {
  DomainEventEnvelope,
  ScribeFailedPayload,
  ScribeNoteGeneratedPayload,
  makeDomainEvent,
} from '../../../common/contracts/domain-events';

type ScribeDomainEventName = 'scribe.note.generated' | 'scribe.failed';

export async function emitScribeOutboxEvent(
  tx: Prisma.TransactionClient,
  tenantId: string,
  name: ScribeDomainEventName,
  payload: ScribeNoteGeneratedPayload | ScribeFailedPayload,
): Promise<void> {
  const event: DomainEventEnvelope<typeof payload> = makeDomainEvent(
    name,
    tenantId,
    payload,
  );
  await (tx as Prisma.TransactionClient & {
    outboxEvent: { create: (args: unknown) => Promise<unknown> };
  }).outboxEvent.create({
    data: {
      tenantId,
      topic: event.name,
      payload: event as unknown as Prisma.InputJsonValue,
      published: false,
    },
  });
}
