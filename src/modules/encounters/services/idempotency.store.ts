import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { RedisClient } from '../../../infrastructure/cache/redis.client';

type Stored = { bodyHash: string; encounterId: string; expiresAt: number };

const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * WP-24 POST /encounters Idempotency-Key store.
 * Prefers Redis when available; falls back to process-local Map (dev/tests).
 */
@Injectable()
export class EncounterIdempotencyStore {
  private readonly local = new Map<string, Stored>();

  constructor(private readonly redis: RedisClient) {}

  bodyHash(body: unknown): string {
    return createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
  }

  private key(tenantId: string, idempotencyKey: string): string {
    return `idem:encounters:${tenantId}:${idempotencyKey}`;
  }

  async lookup(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<Stored | null> {
    const k = this.key(tenantId, idempotencyKey);
    const fromRedis = await this.redis.get(k);
    if (fromRedis) {
      try {
        const parsed = JSON.parse(fromRedis) as Stored;
        if (parsed.expiresAt > Date.now()) return parsed;
      } catch {
        /* ignore */
      }
    }
    const local = this.local.get(k);
    if (local && local.expiresAt > Date.now()) return local;
    if (local) this.local.delete(k);
    return null;
  }

  async save(
    tenantId: string,
    idempotencyKey: string,
    bodyHash: string,
    encounterId: string,
  ): Promise<void> {
    const k = this.key(tenantId, idempotencyKey);
    const stored: Stored = { bodyHash, encounterId, expiresAt: Date.now() + TTL_MS };
    this.local.set(k, stored);
    await this.redis.set(k, JSON.stringify(stored), Math.floor(TTL_MS / 1000));
  }
}
