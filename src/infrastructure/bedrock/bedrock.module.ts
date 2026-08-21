import { Module } from '@nestjs/common';
import { BedrockGateway } from './bedrock.gateway';

@Module({
  providers: [BedrockGateway],
  exports: [BedrockGateway],
})
export class BedrockModule {}
