import { createHash } from 'crypto';

/**
 * PHI-safe semantic fingerprint for narrative cache.
 * Uses only de-identified clinical flags / codes — never free-text notes.
 */

export interface NarrativeCacheKeyInput {
  tenantId: string;
  procedureCode: string;
  payer: string;
  diagnosisCodes: string[];
  clinicalFlagsJson: string;
  factKeys: string[];
  promptVersion: string;
}

/** Exact-match key (Redis). */
export function narrativeCacheKey(input: NarrativeCacheKeyInput): string {
  const material = [
    input.tenantId,
    input.procedureCode,
    input.payer,
    [...input.diagnosisCodes].sort().join(','),
    input.clinicalFlagsJson,
    [...input.factKeys].sort().join(','),
    input.promptVersion,
  ].join('|');
  return `preauth:narrative:${createHash('sha256').update(material).digest('hex')}`;
}

/**
 * Deterministic bag-of-tokens embedding (no external model).
 * Enough for near-duplicate routine claims without sending PHI to an embed API.
 */
export function bagOfTokensEmbedding(text: string, dims = 64): number[] {
  const vec = new Array<number>(dims).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    vec[idx]! += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot;
}

export const SEMANTIC_CACHE_THRESHOLD = 0.97;
export const NARRATIVE_CACHE_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
