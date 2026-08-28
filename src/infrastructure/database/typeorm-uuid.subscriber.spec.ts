import { randomUUID } from 'crypto';
import { TypeormUuidSubscriber } from './typeorm-uuid.subscriber';

describe('TypeormUuidSubscriber', () => {
  const subscriber = new TypeormUuidSubscriber();

  it('assigns id and timestamps before insert', () => {
    const entity: Record<string, unknown> = {
      id: undefined,
      createdAt: undefined,
      updatedAt: undefined,
    };
    subscriber.beforeInsert({ entity } as never);
    expect(typeof entity.id).toBe('string');
    expect(entity.createdAt).toBeInstanceOf(Date);
    expect(entity.updatedAt).toBeInstanceOf(Date);
  });

  it('does not overwrite an existing id', () => {
    const existing = randomUUID();
    const entity: Record<string, unknown> = { id: existing };
    subscriber.beforeInsert({ entity } as never);
    expect(entity.id).toBe(existing);
  });
});
