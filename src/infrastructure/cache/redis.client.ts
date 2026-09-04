import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { currentTenantId } from '../../common/tenancy/tenant-context';

/**
 * ElastiCache Redis — sessions, locks, idempotency keys, rules cache.
 * Metadata / tokens only; do not put clear PHI in Redis.
 * Stub when REDIS_URL is unset.
 */
@Injectable()
export class RedisClient implements OnModuleDestroy {
  private readonly logger = new Logger(RedisClient.name);
  private redis: Redis | null = null;

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
    return Boolean(this.config.get<string>('redis.url'));
  }

  private async ensure(): Promise<Redis | null> {
    if (!this.configured) return null;
    if (this.redis) return this.redis;
    try {
      const url = this.config.get<string>('redis.url')!;
      this.redis = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      this.redis.on('error', (err) => {
        this.logger.debug(`Redis offline: ${err.message}`);
      });
      await this.redis.connect();
      return this.redis;
    } catch (err) {
      this.logger.warn(
        `Redis connect failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.redis = null;
      return null;
    }
  }

  private prefix(key: string): string {
    const tenant = currentTenantId() ?? 'public';
    return `t:${tenant}:${key}`;
  }

  async get(key: string): Promise<string | null> {
    const r = await this.ensure();
    if (!r) return null;
    return r.get(this.prefix(key));
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const r = await this.ensure();
    if (!r) return;
    const k = this.prefix(key);
    if (ttlSeconds && ttlSeconds > 0) {
      await r.set(k, value, 'EX', ttlSeconds);
    } else {
      await r.set(k, value);
    }
  }

  async ping(): Promise<boolean> {
    const r = await this.ensure();
    if (!r) return false;
    const pong = await r.ping();
    return pong === 'PONG';
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
      this.redis = null;
    }
  }
}
