import { Module } from '@nestjs/common';
import { InMemoryRulesStore, RULES_CATALOG } from './catalog';
import { RulesPrismaSync } from './prisma-sync';
import { RulesEvaluator } from './rules.evaluator';

@Module({
  providers: [
    InMemoryRulesStore,
    { provide: RULES_CATALOG, useExisting: InMemoryRulesStore },
    RulesPrismaSync,
    RulesEvaluator,
  ],
  exports: [RulesEvaluator, RULES_CATALOG, InMemoryRulesStore, RulesPrismaSync],
})
export class RulesEngineModule {}
