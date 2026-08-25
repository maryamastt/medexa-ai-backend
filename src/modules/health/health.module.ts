import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { HealthController } from './health.controller';
import { RootController } from './root.controller';

@Module({
  imports: [TerminusModule, PrismaModule, CacheModule],
  controllers: [RootController, HealthController],
})
export class HealthModule {}
