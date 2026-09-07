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
import { buildDatabaseUrl } from '../../config/configuration';
import {
  createDatabasePoolConfig,
  isDatabaseConfigured,
  type DatabaseSettings,
} from './database-pool-config';
import {
  isUuid,
  tenantAls,
  type TenantStore,
} from '../../common/tenancy/tenant-context';

export type DbClient = PrismaClient | Prisma.TransactionClient;

/**
 * Nest wrapper around PrismaClient (adapter + tenancy helpers).
 * Interface merge lets services use `this.prisma.model` / `$transaction`
 * like a plain PrismaClient; Proxy forwards those to the live client.
 */
export interface PrismaService extends PrismaClient {}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private pool: Pool | null = null;
  private client: PrismaClient | null = null;
  private connectionAttempt: Promise<boolean> | null = null;

  constructor(private readonly config: ConfigService) {
    // Forward PrismaClient delegates ($transaction, denialCase, …) onto this instance.
    // Nest accepts Proxy-returned providers.
    // eslint-disable-next-line no-constructor-return -- intentional DI Proxy
    return new Proxy(this, {
      get: (target, prop, receiver) => {
        if (prop === 'then') return undefined;
        if (Reflect.has(target, prop)) {
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const client = target.client;
        if (client != null && typeof prop === 'string' && prop in client) {
          const value = Reflect.get(client, prop as keyof PrismaClient);
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(client)
            : value;
        }
        return undefined;
      },
    });
  }

  private get databaseSettings(): DatabaseSettings {
    return (
      this.config.get<DatabaseSettings>('database') ?? {
        authMode: process.env.DB_AUTH_MODE === 'iam' ? 'iam' : 'password',
        url: buildDatabaseUrl(process.env),
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT ?? '5432'),
        name: process.env.DB_NAME,
        user: process.env.DB_USER,
        region:
          process.env.AWS_REGION ??
          (process.env.DB_HOST?.includes('us-east-1') ? 'us-east-1' : 'me-central-1'),
      }
    );
  }

  get enabled(): boolean {
    const allowInJest = process.env.PRISMA_ENABLE_IN_JEST === 'true';
    return (
      isDatabaseConfigured(this.databaseSettings) &&
      (!process.env.JEST_WORKER_ID || allowInJest)
    );
  }

  /** True when Prisma is connected and tenantId is a UUID (safe for @db.Uuid columns). */
  canPersist(tenantId: string): boolean {
    return this.enabled && this.client != null && isUuid(tenantId);
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('Prisma disabled (no database URL or running under Jest)');
      return;
    }
    // Do not block Nest boot / ALB health checks on RDS IAM connect latency.
    void this.ensureConnected();
  }

  /** Await a live Prisma client (idempotent, including while startup connect is in flight). */
  async ensureConnected(): Promise<boolean> {
    if (!this.enabled) return false;
    if (this.client) return true;
    if (!this.connectionAttempt) {
      this.connectionAttempt = this.connect().finally(() => {
        this.connectionAttempt = null;
      });
    }
    return this.connectionAttempt;
  }

  private async connect(): Promise<boolean> {
    let pool: Pool | null = null;
    let client: PrismaClient | null = null;
    try {
      pool = new Pool(createDatabasePoolConfig(this.databaseSettings));
      const adapter = new PrismaPg(pool);
      client = new PrismaClient({ adapter });
      await client.$connect();
      this.pool = pool;
      this.client = client;
      this.logger.log('Prisma connected');
      return true;
    } catch (err) {
      this.logger.warn(
        `Prisma not connected: ${err instanceof Error ? err.message : String(err)}`,
      );
      await client?.$disconnect().catch(() => undefined);
      await pool?.end().catch(() => undefined);
      return false;
    }
  }

  async onModuleDestroy() {
    await this.client?.$disconnect();
    await this.pool?.end();
  }

  /** Unscoped client — health checks / bootstrap only. */
  get raw(): PrismaClient {
    if (!this.client) {
      throw new ForbiddenException('Database is not configured');
    }
    return this.client;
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
    if (!this.client) {
      throw new ForbiddenException('Database is not configured');
    }
    return this.client;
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
    if (!this.enabled || !this.client) {
      return tenantAls.run(store, fn);
    }
    return this.client.$transaction(
      async (tx) => {
        await this.applyTenantGuc(tx, store);
        return tenantAls.run({ ...store, tx }, fn);
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  /**
   * HLD §9.8 — open an interactive transaction with tenant-scoped RLS GUCs.
   * Pre-auth services (assessment, decision, submission) use this to persist
   * authorization state changes within a single tenant-scoped transaction.
   */
  async withTenantTx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const store = tenantAls.getStore();
    if (!store?.tenantId) {
      throw new ForbiddenException('tenant context required for withTenantTx');
    }
    if (!this.client) {
      throw new ForbiddenException('Database is not configured');
    }
    return this.client.$transaction(
      async (tx) => {
        await this.applyTenantGuc(tx, store);
        return fn(tx);
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    await this.client.$queryRaw`SELECT 1`;
    return true;
  }
}
