/** WP-30 — draft coding suggestions (never auto-posted to encounter/claim). */

export type CodingSystem = 'ICD10CM' | 'CPT' | 'DDC';

export type DiagnosisSuggestion = {
  code: string;
  codingSystem: 'ICD10CM';
  description: string;
  type: 'PRINCIPAL' | 'SECONDARY';
  confidence: number;
  rationale: string;
  dictionaryValidated: boolean;
};

export type ServiceLineSuggestion = {
  code: string;
  codingSystem: 'CPT' | 'DDC';
  description: string;
  quantity: number;
  confidence: number;
  rationale: string;
  dictionaryValidated: boolean;
};

export type CodingSuggestionsPayload = {
  scribeSessionId: string;
  encounterId: string;
  diagnoses: DiagnosisSuggestion[];
  serviceLines: ServiceLineSuggestion[];
  claimsReadinessScore: number;
  advisory: true;
  stub: boolean;
  promptVersion: string;
  generatedAt: string;
};

export type CodingSuggestionsView = CodingSuggestionsPayload & {
  aiProvenance: {
    model: string;
    promptVersion: string;
    tokenized: boolean;
    guardrailAction: string | null;
    latencyMs: number | null;
    inputTokens: number;
    outputTokens: number;
    stub: boolean;
  } | null;
};

export type BedrockCodingDraft = {
  diagnoses?: Array<{
    code?: string;
    codingSystem?: string;
    type?: string;
    confidence?: number;
    rationale?: string;
  }>;
  serviceLines?: Array<{
    code?: string;
    codingSystem?: string;
    quantity?: number;
    confidence?: number;
    rationale?: string;
  }>;
};
