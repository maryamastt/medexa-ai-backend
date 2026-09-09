import {
  LIVE_AURORA_COLUMN_OBJECTS,
  LIVE_AURORA_OBJECT_COUNT,
  LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT,
  KNOWN_BLOCKED_RULE_VERSION_OBJECT,
  buildLiveAuroraRepairPlan,
  classifyLiveAuroraDrift,
  extractMeasuredMinutesExpression,
  generatedExpressionMatches,
  indexSemanticsMatch,
  repairStatementsForDriftObject,
  verifyLiveAuroraAuthoritativeSources,
  type LiveAuroraCatalogSnapshot,
  type SemanticIndexRow,
} from './live-aurora-drift';
import { repairDefinitionFor, type SchemaColumnRow } from './live-demo-schema';

const canonicalExpression = `CASE
  WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
  ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
END`;

function emptySnapshot(): LiveAuroraCatalogSnapshot {
  return {
    tables: [], columns: [], indexes: [], tableSafety: [], uniqueData: [],
    measuredMinutesSafety: null,
  };
}

function indexRow(
  table_name: string,
  index_name: string,
  key_columns: string[],
): SemanticIndexRow {
  return {
    table_name, index_name, key_columns,
    is_unique: true, is_valid: true, nulls_not_distinct: false,
    predicate: null, expressions: null,
  };
}

describe('live Aurora 48-object authoritative inventory', () => {
  it('contains exactly 45 columns, 2 semantic unique indexes and 1 generated column', () => {
    expect(LIVE_AURORA_COLUMN_OBJECTS).toHaveLength(45);
    expect(LIVE_AURORA_UNIQUE_INDEXES).toHaveLength(2);
    expect(LIVE_AURORA_OBJECT_COUNT).toBe(48);
    expect(MEASURED_MINUTES_OBJECT).toBe('service_order.measured_minutes');
  });

  it('validates every object against schema.prisma and committed migrations', async () => {
    const result = await verifyLiveAuroraAuthoritativeSources();
    expect(result.objectCount).toBe(48);
    expect(generatedExpressionMatches(result.canonicalMeasuredMinutesExpression, canonicalExpression)).toBe(true);
  });

  it('extracts the complete nested generated expression, not a substring', () => {
    const sql = `ALTER TABLE service_order
      ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (
        ${canonicalExpression}
      ) STORED;`;
    expect(extractMeasuredMinutesExpression(sql)).toBe(canonicalExpression);
  });
});

describe('live Aurora semantic classification', () => {
  it('accepts PostgreSQL deparse formatting but rejects any full-expression change', () => {
    const deparsed = `CASE WHEN ((started_at IS NULL) OR (ended_at IS NULL))
      THEN NULL::integer
      ELSE (floor((EXTRACT(epoch FROM (ended_at - started_at)) / (60)::numeric)))::integer END`;
    expect(generatedExpressionMatches(deparsed, canonicalExpression)).toBe(true);
    expect(generatedExpressionMatches(
      deparsed.replace('ended_at - started_at', 'started_at - ended_at'),
      canonicalExpression,
    )).toBe(false);
  });

  it('matches unique semantics independently of the physical object name', () => {
    const expected = LIVE_AURORA_UNIQUE_INDEXES[0];
    expect(indexSemanticsMatch(
      indexRow('rule', 'customer_chosen_name', ['tenant_id', 'code']),
      expected,
    )).toBe(true);
    expect(indexSemanticsMatch(
      indexRow('rule', expected.canonicalDatabaseName, ['code', 'tenant_id']),
      expected,
    )).toBe(false);
    expect(indexSemanticsMatch(
      {
        ...indexRow('rule', expected.canonicalDatabaseName, ['tenant_id', 'code']),
        nulls_not_distinct: true,
      },
      expected,
    )).toBe(false);
  });

  it('classifies a semantic index under another name without proposing a duplicate', () => {
    const snapshot = emptySnapshot();
    snapshot.indexes.push(
      indexRow('rule', 'rule_tenant_code_unique', ['tenant_id', 'code']),
      indexRow('rule_version', 'rule_version_pair_unique', ['rule_id', 'version']),
    );
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    const indexes = report.objects.filter((object) => object.kind === 'unique_index');
    expect(indexes.map((object) => object.classification)).toEqual([
      'SEMANTICALLY_PRESENT_DIFFERENT_NAME',
      'SEMANTICALLY_PRESENT_DIFFERENT_NAME',
    ]);
  });

  it('requires authoritative duplicate proof before a missing unique index is safe', () => {
    const snapshot = emptySnapshot();
    snapshot.uniqueData = LIVE_AURORA_UNIQUE_INDEXES.map((index) => ({
      object: index.object, duplicate_group_count: 0n, visibility_authoritative: false,
    }));
    let report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.objects.find((object) => object.object === LIVE_AURORA_UNIQUE_INDEXES[0].object)?.classification)
      .toBe('UNSAFE_REQUIRES_DATA_ACTION');

    snapshot.uniqueData = snapshot.uniqueData.map((probe) => ({
      ...probe, visibility_authoritative: true,
    }));
    report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.objects.find((object) => object.object === LIVE_AURORA_UNIQUE_INDEXES[0].object)?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
  });

  it('rejects duplicate rule tenant/code keys', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    snapshot.uniqueData = [{
      object: LIVE_AURORA_UNIQUE_INDEXES[0].object,
      duplicate_group_count: 1n,
      visibility_authoritative: true,
    }];
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === LIVE_AURORA_UNIQUE_INDEXES[0].object);
    expect(object?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('keeps duplicate rule_version keys explicitly blocked', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule_version'];
    snapshot.uniqueData = [{
      object: KNOWN_BLOCKED_RULE_VERSION_OBJECT,
      duplicate_group_count: 2n,
      visibility_authoritative: true,
    }];
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(buildLiveAuroraRepairPlan(report).blocked.map((entry) => entry.object))
      .toEqual([KNOWN_BLOCKED_RULE_VERSION_OBJECT]);
  });

  it('classifies the generated column only after full expression and safety probes', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['service_order'];
    snapshot.columns = [{
      table_name: 'service_order', column_name: 'measured_minutes', data_type: 'integer',
      udt_name: 'int4', is_nullable: 'YES', column_default: null,
      is_generated: 'NEVER', generation_expression: null,
    }];
    snapshot.measuredMinutesSafety = {
      expected_value_mismatch_count: 0n,
      visibility_authoritative: true,
      unmanaged_dependencies: [],
    };
    let result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('MISMATCHED_SAFE_REPAIR');

    snapshot.measuredMinutesSafety.expected_value_mismatch_count = 1n;
    result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');

    snapshot.measuredMinutesSafety.expected_value_mismatch_count = 0n;
    snapshot.measuredMinutesSafety.unmanaged_dependencies = ['customer_view'];
    result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('uses the exact committed generated expression for a safe replacement', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['service_order'];
    snapshot.columns = [{
      table_name: 'service_order', column_name: 'measured_minutes', data_type: 'integer',
      udt_name: 'int4', is_nullable: 'YES', column_default: null,
      is_generated: 'NEVER', generation_expression: null,
    }];
    snapshot.measuredMinutesSafety = {
      expected_value_mismatch_count: 0n,
      visibility_authoritative: true,
      unmanaged_dependencies: [],
    };
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === MEASURED_MINUTES_OBJECT)!;
    const ddl = repairStatementsForDriftObject(object).join('\n');
    expect(ddl).toContain('DROP COLUMN measured_minutes');
    expect(ddl).toContain('GENERATED ALWAYS AS');
    expect(ddl).toContain('floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer');
    expect(ddl).toContain('STORED');
  });

  it('always returns exactly 48 classifications and never authorizes writes', () => {
    const snapshot = emptySnapshot();
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.classifiedObjectCount).toBe(48);
    expect(report.allObjectsClassified).toBe(true);
    expect(report.writesAllowed).toBe(false);
  });

  it('recognizes a representative canonical column shape', () => {
    const object = 'rule.procedure_codes';
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    const definition = repairDefinitionFor(object)!;
    const row: SchemaColumnRow = {
      table_name: 'rule', column_name: 'procedure_codes', data_type: 'ARRAY',
      udt_name: '_text', is_nullable: 'NO', column_default: "'{}'::text[]",
    };
    expect(definition.postcheck(row)).toBe(true);
    snapshot.columns = [row];
    const result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === object);
    expect(result?.classification).toBe('PRESENT_COMPLIANT');
  });

  it('classifies a missing allowlisted column as safe additive', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    const result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === 'rule.procedure_codes');
    expect(result?.classification).toBe('MISSING_SAFE_ADDITIVE');
  });

  it('classifies the three newly authoritative columns with their exact safety rules', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event', 'appeal'];
    snapshot.tableSafety = [{
      table_name: 'audit_event', row_count: 2n, visibility_authoritative: true,
    }];

    const objects = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects;
    expect(objects.find((entry) => entry.object === 'audit_event.tenant_id')?.classification)
      .toBe('UNSAFE_REQUIRES_DATA_ACTION');
    expect(objects.find((entry) => entry.object === 'audit_event.sequence')?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
    expect(objects.find((entry) => entry.object === 'appeal.appeal_draft')?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
  });

  it('allows missing audit_event.tenant_id only when authoritative visibility proves the table empty', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event'];
    snapshot.tableSafety = [{
      table_name: 'audit_event', row_count: 0n, visibility_authoritative: true,
    }];
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === 'audit_event.tenant_id')!;

    expect(object.classification).toBe('MISSING_SAFE_ADDITIVE');
    expect(repairStatementsForDriftObject(object)).toEqual([
      'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "tenant_id" UUID NOT NULL',
    ]);
  });

  it('uses the exact committed sequence and appeal column definitions', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event', 'appeal'];
    const objects = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects;
    const sequence = objects.find((entry) => entry.object === 'audit_event.sequence')!;
    const appealDraft = objects.find((entry) => entry.object === 'appeal.appeal_draft')!;

    expect(repairStatementsForDriftObject(sequence)).toEqual([
      'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0',
    ]);
    expect(repairStatementsForDriftObject(appealDraft)).toEqual([
      'ALTER TABLE "appeal" ADD COLUMN IF NOT EXISTS "appeal_draft" TEXT',
    ]);
  });
});
