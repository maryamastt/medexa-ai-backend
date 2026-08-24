import { Module } from '@nestjs/common';
import { EventBridgeClientService } from './eventbridge.client';

@Module({
  providers: [EventBridgeClientService],
  exports: [EventBridgeClientService],
})
export class EventsModule {}
