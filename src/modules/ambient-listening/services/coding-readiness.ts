import {
  DiagnosisSuggestion,
  ServiceLineSuggestion,
} from './coding-suggestion.types';

export function computeClaimsReadinessScore(input: {
  diagnoses: DiagnosisSuggestion[];
  serviceLines: ServiceLineSuggestion[];
  soapAttested: boolean;
}): number {
  const items = [...input.diagnoses, ...input.serviceLines];
  if (items.length === 0) return 0;

  let score = input.soapAttested ? 85 : 65;
  for (const item of items) {
    if (!item.dictionaryValidated) score -= 15;
    if (item.confidence < 0.7) score -= 10;
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}
