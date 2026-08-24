import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  isUuid,
  tenantAls,
  type TenantStore,
} from '../../common/tenancy/tenant-context';

export type DbClient = PrismaClient | Prisma.TransactionClient;

/** Prisma model delegates live on a merged interface, not the class body. */
export interface PrismaService extends PrismaClient {}

const IDLE_DATABASE_URL = 'postgresql://127.0.0.1:9/medexa_unconfigured';

function resolveDatabaseUrl(config: ConfigService): string | undefined {
  if (process.env.JEST_WORKER_ID) return undefined;
  return config.get<string>('database.url') || process.env.DATABASE_URL || undefined;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: Pool;
  private _enabled: boolean;

  constructor(config: ConfigService) {
    const url = resolveDatabaseUrl(config);
    const pool = new Pool({
      connectionString: url ?? IDLE_DATABASE_URL,
      connectionTimeoutMillis: url ? 5000 : 1,
      max: url ? 10 : 1,
    });
    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;
    this._enabled = Boolean(url);
  }

  get enabled(): boolean {
    return this._enabled;
  }

  /** True when Prisma is connected and tenantId is a UUID (safe for @db.Uuid columns). */
  canPersist(tenantId: string): boolean {
    return this._enabled && isUuid(tenantId);
  }

  async onModuleInit() {
    if (!this._enabled) {
      this.logger.warn('Prisma disabled (no DATABASE_URL or running under Jest)');
      return;
    }
    try {
      await this.$connect();
      this.logger.log('Prisma connected');
    } catch (err) {
      this._enabled = false;
      this.logger.warn(
        `Prisma not connected: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy() {
    await this.$disconnect().catch(() => undefined);
    await this.pool.end().catch(() => undefined);
  }

  /**
   * Tenant-scoped client. Prefer ALS transaction from runWithTenant;
   * fail closed if a tenant-bound query runs without tenant context.
   */
  get db(): DbClient {
    const store = tenantAls.getStore();
    if (store?.tx) return store.tx;
    if (!store?.tenantId) {
      throw new ForbiddenException('tenant context required for database access');
    }
    if (!this._enabled) {
      throw new ForbiddenException('Database is not configured');
    }
    return this;
  }

  async applyTenantGuc(
    tx: Prisma.TransactionClient,
    store: Pick<TenantStore, 'tenantId' | 'userId' | 'role'>,
  ): Promise<void> {
    if (!isUuid(store.tenantId)) {
      throw new ForbiddenException('tenant_id must be a UUID');
    }
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${store.tenantId}, true)`;
    if (store.userId && isUuid(store.userId)) {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${store.userId}, true)`;
    }
    if (store.role) {
      await tx.$executeRaw`SELECT set_config('app.role', ${store.role}, true)`;
    }
  }

  async runWithTenant<T>(
    store: Omit<TenantStore, 'tx'>,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!this._enabled) {
      return tenantAls.run(store, fn);
    }
    return this.$transaction(
      async (tx) => {
        await this.applyTenantGuc(tx, store);
        return tenantAls.run({ ...store, tx }, fn);
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  async ping(): Promise<boolean> {
    if (!this._enabled) return false;
    await this.$queryRaw`SELECT 1`;
    return true;
  }
}
