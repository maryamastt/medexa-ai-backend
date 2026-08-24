import { TypeOrmModuleOptions } from '@nestjs/typeorm';

export function databaseConfig(): TypeOrmModuleOptions {
  const url = process.env.DATABASE_URL;
  const isProd = process.env.NODE_ENV === 'production';
  return {
    type: 'postgres',
    url: url ?? 'postgresql://127.0.0.1:1/medexa_unconfigured',
    ssl: url && !url.includes('localhost') && !url.includes('127.0.0.1')
      ? { rejectUnauthorized: isProd }
      : false,
    autoLoadEntities: true,
    // Schema changes are explicit migrations in every environment.
    synchronize: false,
    migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],
    migrationsRun: Boolean(url) && process.env.TYPEORM_MIGRATIONS_RUN === 'true',
    // SQL parameters can contain PHI; never emit them to application logs.
    logging: false,
    retryAttempts: 0,
    manualInitialization: true,
  };
}
