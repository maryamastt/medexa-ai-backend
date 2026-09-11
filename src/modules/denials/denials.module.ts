import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { BedrockModule } from '../../infrastructure/bedrock/bedrock.module';
import { DeidentificationModule } from '../../infrastructure/deidentification/deidentification.module';
import { ClaimSubmissionModule } from '../claim-submission/claim-submission.module';
import { DenialsController } from './denials.controller';
import { ComplaintsController } from './complaints.controller';
import { RecoveriesController } from './recoveries.controller';
import { HicalController } from './hical.controller';
import { DenialsService } from './denials.service';
import { AppealsAgent } from './services/appeals-agent';
import { ComplaintsService } from './services/complaints.service';
import { RecoveryService } from './services/recovery.service';

@Module({
  imports: [
    CommonModule,
    PrismaModule,
    BedrockModule,
    DeidentificationModule,
    forwardRef(() => ClaimSubmissionModule),
  ],
  controllers: [
    DenialsController,
    ComplaintsController,
    RecoveriesController,
    HicalController,
  ],
  providers: [
    DenialsService,
    AppealsAgent,
    ComplaintsService,
    RecoveryService,
  ],
  exports: [
    DenialsService,
    AppealsAgent,
    ComplaintsService,
    RecoveryService,
  ],
})
export class DenialsModule {}

