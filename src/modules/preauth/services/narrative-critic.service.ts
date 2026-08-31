import { Injectable } from '@nestjs/common';
import { ModelGateway } from '../../agents/services/model-gateway';
import {
  buildCriticPrompt,
  parseCriticVerdict,
  type CriticVerdict,
} from '../domain/narrative-critic';
import type { NecessityNarrativeSections } from '../domain/narrative-gate';

/**
 * Haiku "DHA Auditor" critic — reflection loop before human review.
 * Never mutates requirement / payerDecision.
 */
@Injectable()
export class NarrativeCriticService {
  constructor(private readonly models: ModelGateway) {}

  async critique(input: {
    tenantId: string;
    procedureCode: string;
    diagnosisCodes: string[];
    layerReasons: string[];
    clinicalFlags: string;
    sections: NecessityNarrativeSections;
  }): Promise<CriticVerdict> {
    const prompt = buildCriticPrompt({
      procedureCode: input.procedureCode,
      diagnosisCodes: input.diagnosisCodes,
      layerReasons: input.layerReasons,
      clinicalFlags: input.clinicalFlags,
      narrativeJson: JSON.stringify(input.sections),
    });
    const result = await this.models.classify(input.tenantId, prompt, false);
    return parseCriticVerdict(result.text);
  }
}
