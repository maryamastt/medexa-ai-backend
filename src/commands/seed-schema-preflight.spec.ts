import { Prisma } from '@prisma/client';
import * as catalog from './live-aurora-catalog';
import * as drift from './live-aurora-drift';
import { RCM_SEED_GAP_CONTRACTS } from './rcm-seed-required-schema';
import { inspectAuthoritativeSeedSchema, seedCatalogClient, seedSchemaConflicts, seedIndexConflicts } from './seed-schema-preflight';
import type { SqlClient } from './seed-rcm-mock-data';

const empty: drift.LiveAuroraCatalogSnapshot = {
  tables: [], columns: [], indexes: [], tableSafety: [], uniqueData: [], measuredMinutesSafety: null,
};

// Classification fixtures only. Actual physical semantics are covered by the
// catalog/drift/prerequisite suites; no fixture bypass exists in the production gate.
function report(): drift.LiveAuroraDriftReport {
  const classified = drift.classifyLiveAuroraDrift(empty, '');
  return { ...classified, objects: classified.objects.map((object) => ({
    ...object, classification: 'PRESENT_COMPLIANT', reason: 'Explicit test fixture',
  })) };
}

describe('standalone seed authoritative physical-schema gate', () => {
  afterEach(() => jest.restoreAllMocks());

  it('requires every registered contract to be compliant, without a count-based shortcut', () => {
    const good = report();
    expect(good.objects).toHaveLength(drift.LIVE_AURORA_OBJECT_COUNT);
    expect(seedSchemaConflicts(good)).toEqual([]);
    for (const object of good.objects) {
      const invalid = { ...good, objects: good.objects.map((entry) => entry.object === object.object
        ? { ...entry, classification: 'UNSAFE_REQUIRES_DATA_ACTION' as const } : entry) };
      expect(seedSchemaConflicts(invalid)).toEqual([`schema:${object.object}:UNSAFE_REQUIRES_DATA_ACTION`]);
    }
  });

  it.each(['MISSING_SAFE_ADDITIVE', 'MISMATCHED_SAFE_REPAIR', 'UNSAFE_REQUIRES_DATA_ACTION'] as const)(
    'does not treat %s repair eligibility as seed eligibility', (classification) => {
      const good = report();
      good.objects[0].classification = classification;
      expect(seedSchemaConflicts(good)).toEqual([`schema:${good.objects[0].object}:${classification}`]);
    },
  );

  it.each(RCM_SEED_GAP_CONTRACTS.map((contract) => contract.object))('blocks missing reported column %s', (name) => {
    const good = report();
    good.objects.find((object) => object.object === name)!.classification = 'MISSING_SAFE_ADDITIVE';
    expect(seedSchemaConflicts(good)).toEqual([`schema:${name}:MISSING_SAFE_ADDITIVE`]);
  });

  it('retains the rule-version exception only in remediation, never seed eligibility', () => {
    const good = report();
    good.objects.find((object) => object.object === drift.KNOWN_BLOCKED_RULE_VERSION_OBJECT)!.classification = 'UNSAFE_REQUIRES_DATA_ACTION';
    expect(drift.buildLiveAuroraRepairPlan(good).unexpectedUnsafe).toEqual([]);
    expect(drift.buildLiveAuroraRepairPlan(good).blocked).toHaveLength(1);
    expect(seedSchemaConflicts(good)).toEqual([`schema:${drift.KNOWN_BLOCKED_RULE_VERSION_OBJECT}:UNSAFE_REQUIRES_DATA_ACTION`]);
  });

  it('accepts verified equivalent key names but still requires actual immediate, ready key evidence', () => {
    const good = report();
    const key = good.objects.find((object) => object.object === drift.KNOWN_BLOCKED_RULE_VERSION_OBJECT)!;
    key.classification = 'SEMANTICALLY_PRESENT_DIFFERENT_NAME';
    key.actualDatabaseName = 'equivalent_key';
    expect(seedSchemaConflicts(good)).toEqual([]);
    const snapshot = { ...empty, indexes: drift.LIVE_AURORA_UNIQUE_INDEXES.map((expected) => ({
      table_name: expected.table, index_name: 'equivalent_key', key_columns: [...expected.columns],
      is_unique: true, is_valid: true, is_immediate: true, canonical_semantics: true,
      nulls_not_distinct: false, predicate: null, expressions: null,
    })) };
    expect(seedIndexConflicts(snapshot)).toEqual([]);
    for (const field of ['is_immediate', 'canonical_semantics', 'is_valid', 'is_unique'] as const) {
      const mismatched = { ...snapshot, indexes: snapshot.indexes.map((index) => ({ ...index, [field]: false })) };
      expect(seedIndexConflicts(mismatched)).toHaveLength(2);
    }
    expect(seedIndexConflicts(empty)).toHaveLength(2);
  });

  it.each(['missing', 'duplicate', 'invented', 'false-completeness'])(
    'rejects a %s inventory even if advertised counts claim success', (kind) => {
      const good = report();
      if (kind === 'missing') good.objects.pop();
      if (kind === 'duplicate') good.objects[0] = good.objects[1];
      if (kind === 'invented') good.objects[0] = { ...good.objects[0], object: 'invented.contract' };
      if (kind === 'false-completeness') good.allObjectsClassified = false;
      expect(() => seedSchemaConflicts(good)).toThrow('must be classified');
    },
  );

  it('uses real classifiers for an absent catalog, leaving all unknown prerequisites blocked', async () => {
    const sources = jest.spyOn(drift, 'verifyLiveAuroraAuthoritativeSources');
    const read = jest.spyOn(catalog, 'readLiveAuroraCatalogSnapshot').mockResolvedValue(empty);
    const query = jest.fn();
    const conflicts = await inspectAuthoritativeSeedSchema({ query } as SqlClient);
    expect(conflicts).toContain('schema:authorization_request.e_tag:UNSAFE_REQUIRES_DATA_ACTION');
    expect(conflicts).toContain('schema:table:patient:UNSAFE_REQUIRES_DATA_ACTION');
    expect(conflicts).toContain(`schema:${drift.KNOWN_BLOCKED_RULE_VERSION_OBJECT}:UNSAFE_REQUIRES_DATA_ACTION`);
    expect(sources).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sources.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0]);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(['source', 'probe'])('treats %s failures as unavailable evidence and sanitizes messages', async (stage) => {
    const secret = 'postgresql://sensitive-user:sensitive-password@not-a-real-host/db';
    if (stage === 'source') jest.spyOn(drift, 'verifyLiveAuroraAuthoritativeSources').mockRejectedValue(new Error(secret));
    const read = jest.spyOn(catalog, 'readLiveAuroraCatalogSnapshot').mockRejectedValue(new Error(secret));
    const query = jest.fn();
    expect(await inspectAuthoritativeSeedSchema({ query } as SqlClient)).toEqual(['schema:authoritative_verification:unavailable']);
    if (stage === 'source') expect(read).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('preserves parameterized read-only SQL and values on the same seeder connection', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ value: 'ok' }] });
    const client = seedCatalogClient({ query } as SqlClient);
    const value = "quote' ; not SQL";
    expect(await client.$queryRaw(Prisma.sql`SELECT ${value}::text AS value`)).toEqual([{ value: 'ok' }]);
    expect(query).toHaveBeenCalledWith('SELECT $1::text AS value', [value]);
    expect(query.mock.calls[0][0]).not.toContain(value);
  });
});
