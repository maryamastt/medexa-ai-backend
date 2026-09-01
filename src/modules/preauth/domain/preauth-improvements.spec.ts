import {
  bagOfTokensEmbedding,
  cosineSimilarity,
  narrativeCacheKey,
  SEMANTIC_CACHE_THRESHOLD,
} from './narrative-cache';
import { parseCriticVerdict } from './narrative-critic';
import { queryClinicalContext } from './clinical-context-query';

describe('narrative semantic cache helpers', () => {
  it('builds stable cache keys for same de-id inputs', () => {
    const a = narrativeCacheKey({
      tenantId: 't1',
      procedureCode: '72148',
      payer: 'TPA-001',
      diagnosisCodes: ['I10', 'M545'],
      clinicalFlagsJson: '{"chronic":true}',
      factKeys: ['procedure', 'payer'],
      promptVersion: 'v2',
    });
    const b = narrativeCacheKey({
      tenantId: 't1',
      procedureCode: '72148',
      payer: 'TPA-001',
      diagnosisCodes: ['M545', 'I10'],
      clinicalFlagsJson: '{"chronic":true}',
      factKeys: ['payer', 'procedure'],
      promptVersion: 'v2',
    });
    expect(a).toBe(b);
    expect(a.startsWith('preauth:narrative:')).toBe(true);
  });

  it('cosine similarity is high for near-duplicate bags', () => {
    const a = bagOfTokensEmbedding('72148 TPA chronic physio failed nsaid');
    const b = bagOfTokensEmbedding('72148 TPA chronic physio failed nsaid mri');
    expect(cosineSimilarity(a, b)).toBeGreaterThanOrEqual(0.85);
    expect(SEMANTIC_CACHE_THRESHOLD).toBeGreaterThan(0.9);
  });
});

describe('narrative critic parser', () => {
  it('parses PASS verdict', () => {
    expect(parseCriticVerdict('{"verdict":"PASS","reasons":["grounded"]}')).toEqual({
      pass: true,
      reasons: ['grounded'],
      raw: '{"verdict":"PASS","reasons":["grounded"]}',
    });
  });

  it('parses FAIL verdict', () => {
    const v = parseCriticVerdict('{"verdict":"FAIL","reasons":["missing prior treatment"]}');
    expect(v.pass).toBe(false);
    expect(v.reasons[0]).toContain('prior');
  });

  it('fail-opens on Bedrock stub', () => {
    expect(parseCriticVerdict('[stub] Bedrock not configured').pass).toBe(true);
  });
});

describe('clinical context query tool', () => {
  it('finds structured evidence without reading free-text PHI blobs', () => {
    const result = queryClinicalContext({
      procedure: '72148',
      conservative_therapy_failed: true,
      note_body: 'Patient Fatima Emirates ID 784-1990-1234567-1 had physio',
      observations: { physio_sessions: 6 },
    });
    expect(result.found).toBe(true);
    expect(result.hits.some((h) => h.matchedKeyword.includes('physio'))).toBe(true);
    expect(result.summary).not.toContain('784-1990');
  });
});
