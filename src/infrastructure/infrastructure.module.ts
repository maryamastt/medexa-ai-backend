import { Module } from '@nestjs/common';
import { BedrockModule } from './bedrock/bedrock.module';
import { DeidentificationModule } from './deidentification/deidentification.module';
import { RulesEngineModule } from './rules-engine/rules-engine.module';
import { OrchestrationModule } from './orchestration/orchestration.module';
import { QueueModule } from './queue/queue.module';
import { CacheModule } from './cache/cache.module';
import { StorageModule } from './storage/storage.module';
import { IdentityModule } from './identity/identity.module';
import { PrismaModule } from './database/prisma.module';
import { DatabaseModule } from './database/database.module';

/**
 * Shared AWS / platform adapters for the modular monolith (ECS Fargate).
 * Domain modules import what they need; they must NOT call Bedrock without
 * going through Deidentification → BedrockGateway.
 *
 * PrismaModule: Group H / WP-24/25 / Group D persistence.
 * DatabaseModule (TypeORM): accounts / eligibility / patients from master.
 */
@Module({
  imports: [
    PrismaModule,
    DatabaseModule,
    BedrockModule,
    DeidentificationModule,
    RulesEngineModule,
    OrchestrationModule,
    QueueModule,
    CacheModule,
    StorageModule,
    IdentityModule,
  ],
  exports: [
    PrismaModule,
    DatabaseModule,
    BedrockModule,
    DeidentificationModule,
    RulesEngineModule,
    OrchestrationModule,
    QueueModule,
    CacheModule,
    StorageModule,
    IdentityModule,
  ],
})
export class InfrastructureModule {}
