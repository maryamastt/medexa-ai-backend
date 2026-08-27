import 'dotenv/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';

export function databaseConfig(): TypeOrmModuleOptions {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env and configure Postgres.',
    );
  }

  return {
    type: 'postgres',

    url,

    autoLoadEntities: true,

    // Schema changes are explicit migrations in every environment.
    synchronize: false,

    migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],

    migrationsRun: process.env.TYPEORM_MIGRATIONS_RUN === 'true',

    // SQL parameters can contain PHI; never emit them to application logs.
    logging: false,

    // Supabase DNS can be flaky on some networks (IPv6-only host / timeouts).
    retryAttempts: 15,
    retryDelay: 3000,
    connectTimeoutMS: 15_000,
  };
}
