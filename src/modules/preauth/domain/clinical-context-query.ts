/**
 * Read-only clinical context tool — agentic fact enrichment without EHR write.
 * Searches already-loaded structured facts / note keys for evidence keywords.
 * Never invents PHI; never changes auth requirement.
 */

import { sanitizePromptInput } from './prompt-sanitizer';

export interface ClinicalContextHit {
  key: string;
  value: string;
  matchedKeyword: string;
}

export interface ClinicalContextQueryResult {
  found: boolean;
  hits: ClinicalContextHit[];
  summary: string;
}

const DEFAULT_KEYWORDS = [
  'physio',
  'physiotherapy',
  'physical_therapy',
  'conservative',
  'nsaid',
  'analgesic',
  'mri',
  'imaging',
  'referral',
  'failed',
  'chronic',
  'pain',
  'therapy',
  'rehab',
];

export function queryClinicalContext(
  facts: Record<string, unknown>,
  keywords: string[] = DEFAULT_KEYWORDS,
): ClinicalContextQueryResult {
  const hits: ClinicalContextHit[] = [];
  const lowerKeywords = keywords.map((k) => k.toLowerCase());

  walk('', facts, (path, value) => {
    const hay = `${path} ${value}`.toLowerCase();
    for (const kw of lowerKeywords) {
      if (hay.includes(kw)) {
        hits.push({ key: path || '(root)', value, matchedKeyword: kw });
        break;
      }
    }
  });

  // Cap to avoid prompt bloat
  const capped = hits.slice(0, 12).map((hit) => ({
    ...hit,
    value: sanitizePromptInput(hit.value).text,
  }));
  return {
    found: capped.length > 0,
    hits: capped,
    summary: sanitizePromptInput(
      capped.length
        ? capped.map((h) => `${h.key}=${h.value} (~${h.matchedKeyword})`).join('; ')
        : 'No matching structured clinical evidence found in loaded facts',
    ).text,
  };
}

function walk(
  path: string,
  node: unknown,
  visit: (path: string, value: string) => void,
  depth = 0,
): void {
  if (depth > 6 || node == null) return;
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    visit(path, String(node));
    return;
  }
  if (Array.isArray(node)) {
    node.slice(0, 20).forEach((item, i) => walk(`${path}[${i}]`, item, visit, depth + 1));
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      // Skip free-text clinical blobs that may contain PHI
      if (k === 'clinical' && typeof v === 'object') {
        // Only boolean/number flags under clinical
        for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
          if (typeof cv === 'boolean' || typeof cv === 'number') {
            visit(path ? `${path}.clinical.${ck}` : `clinical.${ck}`, String(cv));
          }
        }
        continue;
      }
      if (/note|narrative|text|body|comment|emirates|mrn|patient/i.test(k) && typeof v === 'string') {
        continue;
      }
      walk(path ? `${path}.${k}` : k, v, visit, depth + 1);
    }
  }
}
