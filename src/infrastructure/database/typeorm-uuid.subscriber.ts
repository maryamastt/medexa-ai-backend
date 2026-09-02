import { randomUUID } from 'crypto';
import { EntitySubscriberInterface, EventSubscriber, InsertEvent } from 'typeorm';

/**
 * Prisma owns the schema; TypeORM inserts must supply PK + timestamps explicitly.
 * Active only when DEMO_RUN_ENABLED (see database.config.ts).
 */
@EventSubscriber()
export class TypeormUuidSubscriber implements EntitySubscriberInterface {
  beforeInsert(event: InsertEvent<Record<string, unknown>>): void {
    const entity = event.entity;
    if (!entity) return;

    if (entity.id === null || entity.id === undefined || entity.id === '') {
      entity.id = randomUUID();
    }

    const now = new Date();
    if (!('createdAt' in entity) || entity.createdAt == null) {
      entity.createdAt = now;
    }
    if (!('updatedAt' in entity) || entity.updatedAt == null) {
      entity.updatedAt = now;
    }
  }
}
