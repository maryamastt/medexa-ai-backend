import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { BedrockModule } from '../../infrastructure/bedrock/bedrock.module';
import { DeidentificationModule } from '../../infrastructure/deidentification/deidentification.module';
import { DenialsController } from './denials.controller';
import { DenialsService } from './denials.service';
import { AppealsAgent } from './services/appeals-agent';

@Module({
  imports: [
    CommonModule,
    PrismaModule,
    BedrockModule,
    DeidentificationModule,
  ],
  controllers: [DenialsController],
  providers: [DenialsService, AppealsAgent],
  exports: [DenialsService, AppealsAgent],
})
export class DenialsModule {}
