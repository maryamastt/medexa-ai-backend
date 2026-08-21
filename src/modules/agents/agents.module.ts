import { Module } from '@nestjs/common';
import { AgentsController } from './agents.controller';
import { AgentsService } from './agents.service';
import { AgentRunner } from './services/agent-runner';
import { ModelGateway } from './services/model-gateway';
import { DecisionWriter } from './services/decision-writer';
import { AuditWriter } from './services/audit-writer';
import { BedrockModule } from '../../infrastructure/bedrock/bedrock.module';
import { DeidentificationModule } from '../../infrastructure/deidentification/deidentification.module';

/**
 * Shared agent runtime for Medexa domain agents.
 * AI: Amazon Bedrock (Claude) only via ModelGateway + TokenizationService.
 */
@Module({
  imports: [BedrockModule, DeidentificationModule],
  controllers: [AgentsController],
  providers: [
    AgentsService,
    AgentRunner,
    ModelGateway,
    DecisionWriter,
    AuditWriter,
  ],
  exports: [
    AgentsService,
    AgentRunner,
    ModelGateway,
    DecisionWriter,
    AuditWriter,
  ],
})
export class AgentsModule {}
