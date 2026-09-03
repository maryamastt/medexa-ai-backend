import { Logger, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, type DataSourceOptions } from 'typeorm';

import { databaseConfig } from './database.config';
import { PrismaModule } from './prisma.module';

const log = new Logger('DatabaseModule');

@Module({
  imports: [
    PrismaModule,
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        ...databaseConfig(),
        // Factory owns initialize(); prevent Nest from retrying and blocking boot.
        manualInitialization: true,
      }),
      dataSourceFactory: async (options) => {
        const ds = new DataSource(options as DataSourceOptions);
        if (!process.env.DATABASE_URL) {
          log.warn('DATABASE_URL unset — TypeORM idle');
          return ds;
        }
        try {
          if (!ds.isInitialized) await ds.initialize();
        } catch (err) {
          log.warn(
            `TypeORM not connected: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return ds;
      },
    }),
  ],
  exports: [TypeOrmModule, PrismaModule],
})
export class DatabaseModule {}
