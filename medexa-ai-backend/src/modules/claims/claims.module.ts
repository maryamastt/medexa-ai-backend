import { Module } from '@nestjs/common';
import { ClaimsController } from './claims.controller';
import { ClaimsService } from './claims.service';

/**
 * NestJS domain module skeleton.
 * Controllers, services, DTOs, and entities will be filled from the Medexa API spec.
 */
@Module({
  controllers: [ClaimsController],
  providers: [ClaimsService],
  exports: [ClaimsService],
})
export class ClaimsModule {}
