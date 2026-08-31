import { Injectable } from '@nestjs/common';
import {
  queryClinicalContext,
  type ClinicalContextQueryResult,
} from '../domain/clinical-context-query';
import { ClinicalFactsService } from './clinical-facts.service';

/**
 * Agentic tool: query_clinical_context (read-only).
 * Loads order facts and searches structured keys for evidence.
 * Does not invent documents or change deterministic assessment.
 */
@Injectable()
export class ClinicalContextTool {
  constructor(private readonly clinicalFacts: ClinicalFactsService) {}

  async query(input: {
    tenantId: string;
    serviceOrderId: string;
    keywords?: string[];
  }): Promise<ClinicalContextQueryResult> {
    const ctx = await this.clinicalFacts.loadOrderContext(
      input.tenantId,
      input.serviceOrderId,
    );
    return queryClinicalContext(ctx.facts, input.keywords);
  }
}
