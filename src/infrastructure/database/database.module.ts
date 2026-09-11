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
      useFactory: () => databaseConfig(),
    }),
  ],
  exports: [TypeOrmModule, PrismaModule],
})
export class DatabaseModule {}
