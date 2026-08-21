import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * ElastiCache Redis stub — sessions, locks, idempotency keys, rules cache.
 * Metadata / tokens only; do not put clear PHI in Redis.
 */
@Injectable()
export class RedisClient implements OnModuleDestroy {
  private readonly logger = new Logger(RedisClient.name);

  constructor(private readonly config: ConfigService) {
    this.logger.debug(`Redis URL configured: ${this.config.get('redis.url')}`);
  }

  async get(_key: string): Promise<string | null> {
    return null;
  }

  async set(_key: string, _value: string, _ttlSeconds?: number): Promise<void> {
    // Skeleton — wire ioredis when Redis is available locally / in AWS.
  }

  async onModuleDestroy() {
    // close connection when implemented
  }
}
