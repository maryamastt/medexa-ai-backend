import { Module } from '@nestjs/common';
import { BedrockModule } from './bedrock/bedrock.module';
import { DeidentificationModule } from './deidentification/deidentification.module';
import { RulesEngineModule } from './rules-engine/rules-engine.module';
import { OrchestrationModule } from './orchestration/orchestration.module';
import { QueueModule } from './queue/queue.module';
import { CacheModule } from './cache/cache.module';
import { StorageModule } from './storage/storage.module';
import { IdentityModule } from './identity/identity.module';
import { PrismaModule } from './prisma/prisma.module';
import { PrismaModule as DatabasePrismaModule } from './database/prisma.module';
import { EventsModule } from './events/events.module';
import { DatabaseModule } from './database/database.module';

/**
 * Shared AWS / platform adapters for the modular monolith (ECS Fargate).
 * Domain modules import what they need; they must NOT call Bedrock without
 * going through Deidentification → BedrockGateway.
 */
@Module({
  imports: [
    PrismaModule,
    DatabasePrismaModule,
    DatabaseModule,
    BedrockModule,
    DeidentificationModule,
    RulesEngineModule,
    OrchestrationModule,
    QueueModule,
    CacheModule,
    StorageModule,
    IdentityModule,
    EventsModule,
  ],
  exports: [
    PrismaModule,
    DatabasePrismaModule,
    DatabaseModule,
    BedrockModule,
    DeidentificationModule,
    RulesEngineModule,
    OrchestrationModule,
    QueueModule,
    CacheModule,
    StorageModule,
    IdentityModule,
    EventsModule,
  ],
})
export class InfrastructureModule {}
