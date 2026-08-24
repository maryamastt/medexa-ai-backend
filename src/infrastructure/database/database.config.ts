import { TypeOrmModuleOptions } from '@nestjs/typeorm';

export function databaseConfig(): TypeOrmModuleOptions {
  const url = process.env.DATABASE_URL;
  return {
    type: 'postgres',
    url: url ?? 'postgresql://127.0.0.1:1/medexa_unconfigured',
    autoLoadEntities: true,
    // Schema changes are explicit migrations in every environment.
    synchronize: false,
    migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],
    migrationsRun: Boolean(url) && process.env.TYPEORM_MIGRATIONS_RUN === 'true',
    // SQL parameters can contain PHI; never emit them to application logs.
    logging: false,
    retryAttempts: url ? 10 : 0,
    manualInitialization: !url,
  };
}
