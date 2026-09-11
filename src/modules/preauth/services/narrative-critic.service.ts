import { Injectable } from '@nestjs/common';
import { ModelGateway } from '../../agents/services/model-gateway';
import {
  ACTIVE_CRITIC_MODEL_KEY,
  modelAttribution,
} from '../constants/model-registry';
import {
  ACTIVE_CRITIC_PROMPT_KEY,
  getPromptDefinition,
  promptAttribution,
} from '../constants/prompt-registry';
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
  }): Promise<CriticVerdict & { promptHash: string; modelHash: string }> {
    const promptMeta = promptAttribution(ACTIVE_CRITIC_PROMPT_KEY);
    const criticPrompt = getPromptDefinition(ACTIVE_CRITIC_PROMPT_KEY);
    const modelMeta = modelAttribution(ACTIVE_CRITIC_MODEL_KEY);
    const prompt = buildCriticPrompt({
      procedureCode: input.procedureCode,
      diagnosisCodes: input.diagnosisCodes,
      layerReasons: input.layerReasons,
      clinicalFlags: input.clinicalFlags,
      narrativeJson: JSON.stringify(input.sections),
      systemTemplate: criticPrompt.template,
    });
    const result = await this.models.classify(prompt, false);
    const verdict = parseCriticVerdict(result.text);
    return {
      ...verdict,
      promptHash: promptMeta.promptHash,
      modelHash: modelMeta.modelHash,
    };
  }
}
