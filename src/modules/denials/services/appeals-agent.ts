import { Inject, Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { RULES_CATALOG, type RulesCatalog } from '../../../infrastructure/rules-engine/catalog';
import { CITATION_SOURCES, LAYER_OUTCOME, REGULATORY_CATEGORY } from '../../../infrastructure/rules-engine/types';

/** Denial Appeal: deterministic regulatory citations; Claude drafts language only. */
@Injectable()
export class AppealsAgent extends BaseAgent {
  readonly agentKey = 'denials_appeals';

  constructor(@Inject(RULES_CATALOG) private readonly catalog: RulesCatalog) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const categories = Array.isArray(input.categories)
      ? (input.categories as string[])
      : [REGULATORY_CATEGORY.CLAIMS_PROCEDURE];
    const citations = this.catalog.listRegulatory(categories).map((row) => ({
      source: CITATION_SOURCES.REGULATORY,
      code: row.key,
      outcome: LAYER_OUTCOME.PASS,
      text: row.shortLabel || row.summary,
      citation: row.citation,
      title: row.title,
    }));
    return {
      agentKey: this.agentKey,
      citations,
      deterministic: true as const,
      draft: null,
    };
  }
}
