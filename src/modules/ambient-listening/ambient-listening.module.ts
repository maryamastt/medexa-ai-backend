import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { BedrockModule } from '../../infrastructure/bedrock/bedrock.module';
import { DeidentificationModule } from '../../infrastructure/deidentification/deidentification.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { AmbientListeningController } from './ambient-listening.controller';
import { ScribeSessionController } from './scribe-session.controller';
import { AmbientListeningService } from './ambient-listening.service';
import { TranscriptionService } from './services/transcription.service';
import { SoapGenerationService } from './services/soap-generation.service';

/**
 * Group C — Ambient Listening (WP-28 transcription, WP-29 SOAP).
 * Lives in ambient-listening only (no separate scribe module).
 */
@Module({
  imports: [
    CommonModule,
    PrismaModule,
    BedrockModule,
    DeidentificationModule,
    StorageModule,
  ],
  controllers: [AmbientListeningController, ScribeSessionController],
  providers: [
    AmbientListeningService,
    TranscriptionService,
    SoapGenerationService,
  ],
  exports: [
    AmbientListeningService,
    TranscriptionService,
    SoapGenerationService,
  ],
})
export class AmbientListeningModule {}
