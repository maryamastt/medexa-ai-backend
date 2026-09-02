import { createHash } from 'node:crypto';
import { BedrockModelRole } from '../../../infrastructure/bedrock/models';

/**
 * Versioned model registry (IMPROVEMENTS #25).
 *
 * Narrative rows cite modelId + modelVersion + modelHash alongside promptHash so
 * a determination is reproducible per HLD §7.
 */

export interface ModelDefinition {
  role: BedrockModelRole;
  modelId: string;
  version: string;
  hash: string;
}

function hashModel(modelId: string): string {
  return createHash('sha256').update(modelId).digest('hex').slice(0, 16);
}

const SONNET_MODEL_ID =
  process.env.BEDROCK_REASONING_MODEL_ID ??
  'anthropic.claude-3-5-sonnet-20241022-v2:0';

const HAIKU_MODEL_ID =
  process.env.BEDROCK_CLASSIFICATION_MODEL_ID ??
  'anthropic.claude-3-5-haiku-20241022-v1:0';

export const MODEL_REGISTRY: Readonly<Record<string, ModelDefinition>> = {
  'preauth-reasoning-v1': {
    role: BedrockModelRole.REASONING,
    modelId: SONNET_MODEL_ID,
    version: 'v1',
    hash: hashModel(SONNET_MODEL_ID),
  },
  'preauth-critic-v1': {
    role: BedrockModelRole.CLASSIFICATION,
    modelId: HAIKU_MODEL_ID,
    version: 'v1',
    hash: hashModel(HAIKU_MODEL_ID),
  },
};

export const ACTIVE_NARRATIVE_MODEL_KEY = 'preauth-reasoning-v1';
export const ACTIVE_CRITIC_MODEL_KEY = 'preauth-critic-v1';

export function getModelDefinition(key: string): ModelDefinition {
  const def = MODEL_REGISTRY[key];
  if (!def) throw new Error(`Unknown model registry key: ${key}`);
  return def;
}

export function modelAttribution(key: string): {
  modelId: string;
  modelVersion: string;
  modelHash: string;
  role: BedrockModelRole;
} {
  const def = getModelDefinition(key);
  return {
    modelId: def.modelId,
    modelVersion: def.version,
    modelHash: def.hash,
    role: def.role,
  };
}
