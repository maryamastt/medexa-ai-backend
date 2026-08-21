import { Module } from '@nestjs/common';
import { RulesEvaluator } from './rules.evaluator';

@Module({
  providers: [RulesEvaluator],
  exports: [RulesEvaluator],
})
export class RulesEngineModule {}
