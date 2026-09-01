import { createHash } from 'node:crypto';

/**
 * Versioned prompt registry (IMPROVEMENTS #25).
 * Stored determinations can cite promptVersion + promptHash for attribution.
 */

export interface PromptDefinition {
  id: string;
  version: string;
  purpose: 'necessity_narrative' | 'narrative_critic';
  template: string;
  hash: string;
}

function hashTemplate(template: string): string {
  return createHash('sha256').update(template).digest('hex').slice(0, 16);
}

const NECESSITY_NARRATIVE_TEMPLATE = [
  'You draft medical-necessity narrative sections for prior authorization.',
  'Use only supplied evidence. Never decide requirement or payer outcome.',
  'Return JSON with sections: clinical_summary, medical_necessity, supporting_evidence.',
  'Every clinical claim must map to supplied evidence ids.',
].join('\n');

const NARRATIVE_CRITIC_TEMPLATE = [
  'You critique a medical-necessity narrative for grounding and completeness.',
  'Return JSON: { pass: boolean, reasons: string[] }.',
  'Do not rewrite the narrative; only evaluate.',
].join('\n');

export const PROMPT_REGISTRY: Readonly<Record<string, PromptDefinition>> = {
  'preauth-necessity-v3': {
    id: 'preauth-necessity',
    version: 'v3',
    purpose: 'necessity_narrative',
    template: NECESSITY_NARRATIVE_TEMPLATE,
    hash: hashTemplate(NECESSITY_NARRATIVE_TEMPLATE),
  },
  'preauth-critic-v2': {
    id: 'preauth-critic',
    version: 'v2',
    purpose: 'narrative_critic',
    template: NARRATIVE_CRITIC_TEMPLATE,
    hash: hashTemplate(NARRATIVE_CRITIC_TEMPLATE),
  },
};

export const ACTIVE_NECESSITY_PROMPT_KEY = 'preauth-necessity-v3';
export const ACTIVE_CRITIC_PROMPT_KEY = 'preauth-critic-v2';

export function getPromptDefinition(key: string): PromptDefinition {
  const def = PROMPT_REGISTRY[key];
  if (!def) {
    throw new Error(`Unknown prompt registry key: ${key}`);
  }
  return def;
}

export function promptAttribution(key: string): {
  promptVersion: string;
  promptHash: string;
  promptId: string;
} {
  const def = getPromptDefinition(key);
  return {
    promptId: def.id,
    promptVersion: def.version,
    promptHash: def.hash,
  };
}
