import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: Pool;
  private readonly databaseEnabled: boolean;

  constructor() {
    const databaseUrl = process.env.DATABASE_URL;
    const pool = new Pool({
      connectionString:
        databaseUrl ?? 'postgresql://medexa:medexa@127.0.0.1:5432/medexa',
      connectionTimeoutMillis: 5000,
      max: 10,
    });
    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;
    this.databaseEnabled = Boolean(databaseUrl);
  }

  async onModuleInit() {
    if (!this.databaseEnabled) return;
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
