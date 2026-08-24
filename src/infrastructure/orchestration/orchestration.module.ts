import { Module } from '@nestjs/common';
import { StepFunctionsClient } from './step-functions.client';

@Module({
  providers: [StepFunctionsClient],
  exports: [StepFunctionsClient],
})
export class OrchestrationModule {}
