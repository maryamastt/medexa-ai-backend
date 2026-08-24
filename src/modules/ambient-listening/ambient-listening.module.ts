import { Module } from '@nestjs/common';
import { AmbientListeningController } from './ambient-listening.controller';
import { AmbientListeningService } from './ambient-listening.service';

/**
 * NestJS domain module skeleton.
 * Controllers, services, DTOs, and entities will be filled from the Medexa API spec.
 */
@Module({
  controllers: [AmbientListeningController],
  providers: [AmbientListeningService],
  exports: [AmbientListeningService],
})
export class AmbientListeningModule {}
