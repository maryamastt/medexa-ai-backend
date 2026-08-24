import { TypeOrmModuleOptions } from '@nestjs/typeorm';

export function databaseConfig(): TypeOrmModuleOptions {
  return {
    type: 'postgres',

    url: process.env.DATABASE_URL,

    autoLoadEntities: true,

    // Schema changes are explicit migrations in every environment.
    synchronize: false,

    migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],

    migrationsRun: process.env.TYPEORM_MIGRATIONS_RUN === 'true',

    // SQL parameters can contain PHI; never emit them to application logs.
    logging: false,
  };
}
