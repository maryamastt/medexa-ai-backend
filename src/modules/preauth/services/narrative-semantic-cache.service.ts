import { Injectable, Logger } from '@nestjs/common';
import { RedisClient } from '../../../infrastructure/cache/redis.client';
import {
  bagOfTokensEmbedding,
  cosineSimilarity,
  narrativeCacheKey,
  NARRATIVE_CACHE_TTL_SECONDS,
  SEMANTIC_CACHE_THRESHOLD,
  type NarrativeCacheKeyInput,
} from '../domain/narrative-cache';
import type { NecessityNarrativeSections } from '../domain/narrative-gate';

type CachePayload = {
  sections: NecessityNarrativeSections;
  narrative: string;
  embedding: number[];
  createdAt: string;
};

/**
 * PHI-safe cache split: exact match for narratives, semantic match for playbook.
 */
@Injectable()
export class NarrativeSemanticCache {
  private readonly logger = new Logger(NarrativeSemanticCache.name);
  private readonly memoryExact = new Map<string, CachePayload>();
  
  // Simple in-memory semantic index for playbook insights
  private readonly playbookMemory = new Map<string, { embedding: number[]; text: string }>();

  constructor(private readonly redis: RedisClient) {}

  // ================= NARRATIVE (EXACT ONLY) =================

  async getExactNarrative(input: NarrativeCacheKeyInput): Promise<CachePayload | null> {
    const key = narrativeCacheKey(input);
    const raw = await this.redis.get(key);
    if (raw) {
      try {
        return JSON.parse(raw) as CachePayload;
      } catch {
        return null;
      }
    }
    return this.memoryExact.get(key) ?? null;
  }

  async putExactNarrative(
    input: NarrativeCacheKeyInput,
    sections: NecessityNarrativeSections,
    narrative: string,
  ): Promise<void> {
    const key = narrativeCacheKey(input);
    const payload: CachePayload = {
      sections,
      narrative,
      embedding: [], // Not needed for exact match
      createdAt: new Date().toISOString(),
    };
    this.memoryExact.set(key, payload);
    try {
      await this.redis.set(
        key,
        JSON.stringify(payload),
        NARRATIVE_CACHE_TTL_SECONDS,
      );
    } catch (err) {
      this.logger.debug(
        `narrative cache set skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ================= PLAYBOOK (SEMANTIC ONLY) =================

  async getSemanticPlaybook(
    queryText: string,
  ): Promise<{ text: string; similarity: number } | null> {
    const query = bagOfTokensEmbedding(queryText);
    let best: { text: string; similarity: number } | null = null;

    for (const [_, payload] of this.playbookMemory) {
      const sim = cosineSimilarity(query, payload.embedding);
      if (sim >= SEMANTIC_CACHE_THRESHOLD && (!best || sim > best.similarity)) {
        best = { text: payload.text, similarity: sim };
      }
    }
    return best;
  }

  async putSemanticPlaybook(key: string, text: string): Promise<void> {
    this.playbookMemory.set(key, {
      embedding: bagOfTokensEmbedding(text),
      text,
    });
  }
}
