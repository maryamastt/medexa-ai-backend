import { Prisma } from '@prisma/client';
import { readLiveAuroraCatalogSnapshot, type CatalogClient } from './live-aurora-catalog';
import {
  assertCompleteLiveAuroraInventory,
  classifyLiveAuroraDrift,
  indexSemanticsMatch,
  LIVE_AURORA_UNIQUE_INDEXES,
  verifyLiveAuroraAuthoritativeSources,
  type LiveAuroraCatalogSnapshot,
  type LiveAuroraDriftReport,
} from './live-aurora-drift';
import type { SqlClient } from './seed-rcm-mock-data';

/** Bridges parameterized, read-only shared probes to the seeder's existing connection. */
export function seedCatalogClient(client: SqlClient): CatalogClient {
  return {
    $queryRaw: async <T>(query: TemplateStringsArray | Prisma.Sql): Promise<T> => {
      if (!('text' in query) || !('values' in query)) throw new Error('Expected a parameterized catalog query');
      const result = await client.query(query.text, query.values);
      return result.rows as T;
    },
  } as CatalogClient;
}

/** Seed eligibility is stricter than repair eligibility: no known-blocked exception. */
export function seedSchemaConflicts(report: LiveAuroraDriftReport): string[] {
  assertCompleteLiveAuroraInventory(report);
  return report.objects
    .filter((object) => object.classification !== 'PRESENT_COMPLIANT'
      && !(object.classification === 'SEMANTICALLY_PRESENT_DIFFERENT_NAME'
        && object.kind === 'unique_index' && Boolean(object.actualDatabaseName)
        && LIVE_AURORA_UNIQUE_INDEXES.some((key) => key.object === object.object)))
    .map((object) => `schema:${object.object}:${object.classification}`);
}

/** Legacy index classifications also require ready, immediate keys for seed use. */
export function seedIndexConflicts(snapshot: LiveAuroraCatalogSnapshot): string[] {
  return LIVE_AURORA_UNIQUE_INDEXES
    .filter((key) => !snapshot.indexes.some((index) => indexSemanticsMatch(index, key)
      && index.is_immediate === true && index.canonical_semantics === true))
    .map((key) => `schema:${key.object}:immediate_key_not_proven`);
}

export async function inspectAuthoritativeSeedSchema(client: SqlClient): Promise<string[]> {
  try {
    // Source verification precedes catalog/data reads. No repair DDL is compiled or executed.
    const authority = await verifyLiveAuroraAuthoritativeSources();
    const snapshot = await readLiveAuroraCatalogSnapshot(seedCatalogClient(client));
    const conflicts = seedSchemaConflicts(classifyLiveAuroraDrift(snapshot, authority.canonicalMeasuredMinutesExpression));
    return conflicts.length > 0 ? conflicts : seedIndexConflicts(snapshot);
  } catch {
    // Failed/hidden probes are unavailable proof, never compliant schema or missing business rows.
    // Raw database messages can contain values/connection information and must not be surfaced.
    return ['schema:authoritative_verification:unavailable'];
  }
}
