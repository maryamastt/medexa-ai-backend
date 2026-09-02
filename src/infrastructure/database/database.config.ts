import 'dotenv/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { buildDatabaseUrl } from '../../config/configuration';
import { isDemoRunEnabled } from '../../modules/demo_run/demo-run.constants';
import { createDatabasePoolConfig } from '../prisma/database-pool-config';
import { TypeormUuidSubscriber } from './typeorm-uuid.subscriber';

export function databaseConfig(): TypeOrmModuleOptions {
  const common: TypeOrmModuleOptions = {
    type: 'postgres',
    autoLoadEntities: true,
    // Defer connect until dataSourceFactory runs; boot must not block on DB.
    manualInitialization: true,
    // ponytail: TypeORM+Prisma dual-store needs explicit PK/timestamps on insert during demo-run only.
    subscribers: isDemoRunEnabled() ? [TypeormUuidSubscriber] : [],
    // Schema changes are explicit migrations in every environment.
    synchronize: false,
    migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],
    migrationsRun: process.env.TYPEORM_MIGRATIONS_RUN === 'true',
    // SQL parameters can contain PHI; never emit them to application logs.
    logging: false,
    // Fail fast in production so ECS health checks can surface DB issues quickly.
    retryAttempts: process.env.NODE_ENV === 'production' ? 3 : 15,
    retryDelay: process.env.NODE_ENV === 'production' ? 2000 : 3000,
    connectTimeoutMS: 15_000,
  };

  if (process.env.DB_AUTH_MODE !== 'iam') {
    return {
      ...common,
      url: buildDatabaseUrl(process.env),
    };
  }

  const pool = createDatabasePoolConfig({
    authMode: 'iam',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? '5432'),
    name: process.env.DB_NAME,
    user: process.env.DB_USER,
    region:
      process.env.AWS_REGION ??
      (process.env.DB_HOST?.includes('us-east-1') ? 'us-east-1' : 'me-central-1'),
  });
  const passwordProvider = pool.password;
  if (typeof passwordProvider !== 'function') {
    throw new Error('IAM database password provider is unavailable');
  }

  return {
    ...common,
    host: pool.host,
    port: pool.port,
    database: pool.database,
    username: pool.user,
    password: async () => passwordProvider(),
    ssl: { rejectUnauthorized: true },
  };
}
