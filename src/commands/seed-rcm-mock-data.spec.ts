import { Pool } from 'pg';
import * as poolConfiguration from '../infrastructure/prisma/database-pool-config';
import {
  runSeedCli,
  resolveSeedDatabaseSettings,
  createSeedPoolConfig,
  buildSeedManifest,
  isCompatibleSeedRow,
  LEGAL_ELIGIBILITY_TYPES,
  parseSeedMode,
  PreflightResult,
  runSeedWorkflow,
  SeedAdapter,
  SeedConflictError,
  SeedRow,
  SqlClient,
  withTransaction,
  validateSeedManifest,
  preflightSeed,
  insertSeedRow,
  assertSeededScenarios,
  EXTENSION_TABLE_COUNTS,
} from './seed-rcm-mock-data';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ConsultationNoteStatus } from '../modules/ambient-listening/ambient-listening.enums';
import { LEGAL_NOTE_SECTIONS } from '../modules/clinical-documentation/consultation-note.constants';
import { EligibilityCheckResult, EligibilityOutcome } from '../modules/eligibility/eligibility.types';
import { inspectAuthoritativeSeedSchema } from './seed-schema-preflight';

// This suite exercises workflow/business SQL with an explicit catalog-only double.
// The authoritative schema gate and its fail-closed catalog behavior have their
// own independent seed-schema-preflight.spec.ts coverage.
jest.mock('./seed-schema-preflight', () => ({
  inspectAuthoritativeSeedSchema: jest.fn(async () => []),
}));

type TestClient = { name: string };

function preflight(overrides: Partial<PreflightResult> = {}): PreflightResult {
  return { missingKeys: [], unchangedKeys: [], conflicts: [], ...overrides };
}

function adapterFor(results: PreflightResult[]) {
  const preflightMock = jest.fn(async () => {
    const result = results.shift();
    if (!result) throw new Error('Unexpected preflight');
    return result;
  });
  const insert = jest.fn(async () => undefined);
  const assert = jest.fn(async () => undefined);
  const transaction = jest.fn(async (client: TestClient, work: (client: TestClient) => Promise<unknown>) => work(client));
  const adapter: SeedAdapter<TestClient> = {
    preflight: preflightMock,
    insert,
    assert,
    transaction: async <T>(client: TestClient, work: (transactionClient: TestClient) => Promise<T>): Promise<T> =>
      transaction(client, work) as Promise<T>,
  };
  return { adapter, preflightMock, insert, assert, transaction };
}

function forScenario(manifest: readonly SeedRow[], scenario: string, table: string): SeedRow[] {
  return manifest.filter((row) => row.scenario === scenario && row.table === table);
}

describe('production-safe RCM mock seeder workflow', () => {
  const tinyManifest: SeedRow[] = [{
    key: 'payer:TEST',
    table: 'payer',
    scenario: 'GLOBAL',
    values: { id: '00000000-0000-4000-8000-000000000001', payer_code: 'TEST' },
    identities: [{ id: '00000000-0000-4000-8000-000000000001' }, { payer_code: 'TEST' }],
  }];
  const client: TestClient = { name: 'test' };

  it('defaults to dry-run and performs zero writes', async () => {
    const mocks = adapterFor([preflight({ missingKeys: ['payer:TEST'] })]);

    const report = await runSeedWorkflow(parseSeedMode([]), tinyManifest, mocks.adapter, client);

    expect(report.mode).toBe('dry-run');
    expect(report.inserted).toBe(0);
    expect(report.plannedInserts).toBe(1);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.assert).not.toHaveBeenCalled();
  });

  it('requires --apply for mutation and a rerun causes zero mutations', async () => {
    const unchanged = preflight({ unchangedKeys: ['payer:TEST'] });
    const mocks = adapterFor([unchanged, unchanged, unchanged]);

    const report = await runSeedWorkflow(parseSeedMode(['--apply']), tinyManifest, mocks.adapter, client);

    expect(report.inserted).toBe(0);
    expect(report.unchanged).toBe(1);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.assert).toHaveBeenCalledTimes(1);
  });

  it('fails closed before a transaction when an existing record conflicts', async () => {
    const mocks = adapterFor([preflight({ conflicts: ['payer:TEST:incompatible'] })]);

    await expect(runSeedWorkflow('apply', tinyManifest, mocks.adapter, client))
      .rejects.toBeInstanceOf(SeedConflictError);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it('classifies incompatible existing business values as a conflict', () => {
    expect(isCompatibleSeedRow(tinyManifest[0], {
      id: '00000000-0000-4000-8000-000000000001',
      payer_code: 'DIFFERENT',
    })).toBe(false);
  });

  it('rolls back the apply transaction on failure', async () => {
    const commands: string[] = [];
    const sqlClient = {
      query: jest.fn(async (sql: string) => {
        commands.push(sql);
        return { rows: [], rowCount: null };
      }),
    } as unknown as SqlClient;

    await expect(withTransaction(sqlClient, async () => {
      throw new Error('injected failure');
    })).rejects.toThrow('injected failure');

    expect(commands).toEqual([
      'BEGIN',
      'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
      'ROLLBACK',
    ]);
  });
});

describe('exact seed numeric compatibility', () => {
  function compatible(actual: unknown, expected: number): boolean {
    const row: SeedRow = { key: 'numeric:fixture', table: 'appeal', scenario: 'NUMERIC',
      values: { recovered_aed: expected }, identities: [{ id: '00000000-0000-4000-8000-000000000001' }] };
    return isCompatibleSeedRow(row, { recovered_aed: actual });
  }

  it.each([null, undefined, false, true, '', ' ', '\t\r\n', NaN, Infinity, -Infinity,
    'NaN', 'Infinity', '-Infinity', '0x0', '0b0', '0o0', '0 AED', [], [0], {},
    { valueOf: () => 0 }, { toString: () => '0' }, new Date(0), Buffer.from('0')].map((actual): [unknown] => [actual]))
    ('rejects a non-numeric value %p when numeric zero is expected', (actual) => {
      expect(compatible(actual, 0)).toBe(false);
    });

  it.each([
    [0, 0], [-0, 0], ['0', 0], ['-0.000', 0], ['0.00e+1000', 0], [0n, 0],
    ['1250.50', 1250.5], ['+001250.5000', 1250.5], ['1.2505e3', 1250.5],
    [' 1250.50 ', 1250.5], ['.125', 0.125], ['125.', 125], ['-0.1250', -0.125],
    ['1e-7', 0.0000001], ['0.000000100000', 0.0000001], [1250n, 1250],
    ['1000000000000000000000', 1e21], ['9007199254740991', Number.MAX_SAFE_INTEGER],
  ] as const)('accepts exact numeric representation %p for %p', (actual, expected) => {
    expect(compatible(actual, expected)).toBe(true);
  });

  it.each([
    ['0.000000000000000000000000000000000001', 0], ['1e-10000', 0],
    ['1250.500000000000000000000000000001', 1250.5],
    ['0.10000000000000001', 0.1], ['9007199254740993', 9007199254740992],
    ['1000000000000000000001', 1e21], ['-1250.50', 1250.5], ['1250.51', 1250.5],
  ] as const)('rejects unequal decimal %p without lossy rounding to %p', (actual, expected) => {
    expect(compatible(actual, expected)).toBe(false);
  });

  it.each([NaN, Infinity, -Infinity])('fails closed for invalid expected numeric value %p', (expected) => {
    expect(compatible(expected, expected)).toBe(false);
    expect(compatible(String(expected), expected)).toBe(false);
  });
});

describe('RCM scenario manifest invariants', () => {
  const manifest = buildSeedManifest();

  it('keeps PAT-029 remittance PENDING with no remit line', () => {
    expect(forScenario(manifest, 'PAT-029', 'remittance')).toHaveLength(1);
    expect(forScenario(manifest, 'PAT-029', 'remittance')[0].values.parse_status).toBe('PENDING');
    expect(forScenario(manifest, 'PAT-029', 'remit_line')).toHaveLength(0);
  });

  it('keeps PAT-030 at identified CO-252 documentation denial with no appeal or evidence', () => {
    const denial = forScenario(manifest, 'PAT-030', 'denial_case')[0];
    expect(denial.values).toMatchObject({
      denial_code: 'CO-252',
      root_cause: 'DOCUMENTATION',
      status: 'IDENTIFIED',
      appeal_draft: null,
    });
    expect(forScenario(manifest, 'PAT-030', 'appeal')).toHaveLength(0);
    expect(forScenario(manifest, 'PAT-030', 'evidence_item')).toHaveLength(0);
  });

  it('uses the same decision code on every PA and service order', () => {
    const authorizations = manifest.filter((row) => row.table === 'authorization_request');
    for (const authorization of authorizations) {
      const order = forScenario(manifest, authorization.scenario, 'service_order')[0];
      expect(order.values.authorization_number).toBe(authorization.values.decision_code);
    }
  });

  it('uses the service-line CPT on every remit line', () => {
    for (const remitLine of manifest.filter((row) => row.table === 'remit_line')) {
      const serviceLine = forScenario(manifest, remitLine.scenario, 'service_line')[0];
      expect(remitLine.values.code).toBe(serviceLine.values.code);
    }
  });

  it('seeds four canonical independent eligibility checks for every patient', () => {
    for (let idx = 1; idx <= 30; idx += 1) {
      const scenario = `PAT-${idx.toString().padStart(3, '0')}`;
      const items = forScenario(manifest, scenario, 'eligibility_check_item');
      expect(items).toHaveLength(4);
      expect(new Set(items.map((row) => row.values.check_type)))
        .toEqual(new Set(LEGAL_ELIGIBILITY_TYPES));
    }
  });

  it('never represents a PENDING eligibility outcome as PASS', () => {
    const pendingChecks = manifest.filter((row) =>
      row.table === 'eligibility_check' && row.values.outcome === EligibilityOutcome.PENDING);
    expect(pendingChecks.length).toBeGreaterThan(0);
    for (const check of pendingChecks) {
      const items = forScenario(manifest, check.scenario, 'eligibility_check_item');
      expect(items.every((row) => row.values.result === EligibilityCheckResult.PENDING)).toBe(true);
      expect(items.some((row) => row.values.result === EligibilityCheckResult.PASS)).toBe(false);
    }
  });

  it('seeds all five canonical legal sections and leaves only PAT-015 unsigned', () => {
    const notes = manifest.filter((row) => row.table === 'consultation_note' && row.values.note_kind === 'CONSULTATION');
    for (const note of notes) {
      const sections = manifest.filter((row) => row.table === 'note_section' && row.values.note_id === note.values.id);
      expect(sections).toHaveLength(5);
      expect(new Set(sections.map((row) => row.values.section)))
        .toEqual(new Set(LEGAL_NOTE_SECTIONS));
      if (note.scenario === 'PAT-015') {
        expect(note.values.status).toBe(ConsultationNoteStatus.DRAFT);
        expect(note.values.signed_at).toBeNull();
      } else {
        expect(note.values.status).toBe(ConsultationNoteStatus.SIGNED);
        expect(note.values.content_hash).toBeInstanceOf(Buffer);
      }
    }
  });

  it('never includes generated measured_minutes in a mutation', () => {
    expect(manifest.some((row) => Object.prototype.hasOwnProperty.call(row.values, 'measured_minutes')))
      .toBe(false);
  });
});

describe('RCM extension fixtures and real SQL adapter (offline)', () => {
  const manifest = buildSeedManifest();
  const adapter: SeedAdapter<SqlClient> = {
    preflight: preflightSeed, insert: insertSeedRow, assert: assertSeededScenarios, transaction: withTransaction,
  };

  // SQL boundary double: no pg Pool, socket, or database operation is used.
  function database() {
    const stored = new Map<string, Record<string, unknown>>();
    const commands: string[] = [];
    let snapshot = new Map(stored);
    let hiddenTable = '';
    let incompatibleType = '';
    const client = { query: jest.fn(async (sql: string, params: unknown[] = []) => {
      commands.push(sql);
      const result = (rows: unknown[], rowCount: number | null = rows.length) => ({ rows, rowCount });
      if (sql === 'BEGIN') { snapshot = new Map(stored); return result([]); }
      if (sql === 'ROLLBACK') { stored.clear(); snapshot.forEach((v, k) => stored.set(k, v)); return result([]); }
      if (sql === 'COMMIT' || sql.startsWith('SET TRANSACTION')) return result([]);
      if (sql.includes('SELECT table_name, column_name')) {
        const fields = new Map<string, { table_name: string; column_name: string; udt_name: string }>();
        for (const row of manifest) for (const column of new Set([...Object.keys(row.values), ...row.identities.flatMap(Object.keys)])) {
          const udt = column === 'appeal_draft' ? row.table === 'appeal' ? 'jsonb' : 'text'
            : column === 'rule_ids' ? '_text' : column === 'model_invocation_id' ? 'uuid' : 'text';
          fields.set(`${row.table}.${column}`, { table_name: row.table, column_name: column,
            udt_name: incompatibleType === `${row.table}.${column}` ? 'int4' : udt });
        }
        fields.set('service_order.measured_minutes', { table_name: 'service_order', column_name: 'measured_minutes', udt_name: 'int4' });
        return result([...fields.values()]);
      }
      if (sql.includes('SELECT data_type, udt_name')) return result([{
        data_type: 'integer', udt_name: 'int4', is_nullable: 'YES', is_generated: 'ALWAYS',
        generation_expression: 'CASE WHEN started_at IS NULL OR ended_at IS NULL THEN NULL ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer END',
      }]);
      if (sql.includes('AS visibility_authoritative')) return result([...new Set(manifest.map((r) => r.table))]
        .map((table_name) => ({ table_name, visibility_authoritative: table_name !== hiddenTable })));
      if (sql.startsWith('SELECT to_jsonb(t)')) {
        const table = sql.match(/FROM "([a-z0-9_]+)"/)![1];
        const clauses = [...sql.matchAll(/t\."([a-z0-9_]+)" IS NOT DISTINCT FROM \$(\d+)/g)];
        const groups = sql.split(' WHERE ')[1].split(' OR ');
        const matches = [...stored.entries()].filter(([key, actual]) => key.startsWith(`${table}:`) && groups.some((group) =>
          clauses.filter((m) => group.includes(m[0])).every((m) => (actual[m[1]] ?? null) === (params[Number(m[2]) - 1] ?? null))));
        return result(matches.map(([, data]) => ({ data })));
      }
      if (sql.startsWith('INSERT INTO')) {
        const match = sql.match(/INSERT INTO "([a-z0-9_]+)" \((.*?)\) VALUES/)!;
        const columns = [...match[2].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
        const row = Object.fromEntries(columns.map((column, i) => {
          const expected = manifest.find((r) => r.table === match[1] && r.values.id === params[columns.indexOf('id')])!.values[column];
          const value = expected && typeof expected === 'object' && !(expected instanceof Date) && !Buffer.isBuffer(expected)
            && column !== 'rule_ids' ? JSON.parse(String(params[i])) : params[i];
          return [column, value];
        }));
        stored.set(`${match[1]}:${row.id ?? JSON.stringify(row)}`, row);
        return result([], 1);
      }
      if (sql.includes('AS pat029_invalid')) return result([{ pat029_invalid: 0 }]);
      if (sql.startsWith('SELECT id, note_id, section')) return result([...stored.entries()]
        .filter(([k, v]) => k.startsWith('note_section:') && (params[0] as unknown[]).includes(v.note_id)).map(([, v]) => v));
      if (sql.startsWith('SELECT id, eligibility_check_id, check_type')) return result([...stored.entries()]
        .filter(([k, v]) => k.startsWith('eligibility_check_item:') && (params[0] as unknown[]).includes(v.eligibility_check_id)).map(([, v]) => v));
      if (sql.startsWith('SELECT id, remittance_id, activity_id')) return result([...stored.entries()]
        .filter(([k, v]) => k.startsWith('remit_line:') && (params[0] as unknown[]).includes(v.remittance_id)).map(([, v]) => v));
      if (sql.includes("SELECT 'appeal'::text")) return result([]);
      throw new Error(`Unexpected SQL in offline test: ${sql}`);
    }) } as unknown as SqlClient;
    return { client, stored, commands, hide: (table: string) => { hiddenTable = table; },
      badType: (field: string) => { incompatibleType = field; } };
  }

  it('runs full preflight with zero dry-run writes, inserts missing rows, and reruns with zero mutations', async () => {
    const db = database();
    const dry = await runSeedWorkflow(parseSeedMode([]), manifest, adapter, db.client);
    expect(dry.plannedInserts).toBe(manifest.length);
    expect(db.commands.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
    expect(db.stored.size).toBe(0);
    const applied = await runSeedWorkflow('apply', manifest, adapter, db.client);
    expect(applied.inserted).toBe(manifest.length);
    for (const [table, count] of Object.entries(EXTENSION_TABLE_COUNTS)) {
      expect(applied.tables[table]).toEqual({ expected: count, verified: count });
    }
    expect(applied.scenarios['PAT-001-WP175'].verified).toBe(applied.scenarios['PAT-001-WP175'].expected);
    const before = [...db.stored.entries()];
    db.commands.length = 0;
    const rerun = await runSeedWorkflow('apply', buildSeedManifest(), adapter, db.client);
    expect(rerun.inserted).toBe(0);
    expect(rerun.unchanged).toBe(manifest.length);
    expect(db.commands.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql))).toBe(false);
    expect([...db.stored.entries()]).toEqual(before);
  });

  it.each(['dry-run', 'apply'] as const)('full %s preflight rejects NULL versus expected numeric zero with zero committed mutations', async (mode) => {
    const db = database();
    const row = manifest.find((r) => r.table === 'appeal' && r.values.recovered_aed === 0)!;
    expect(row).toBeDefined();
    const existing = { ...row.values, recovered_aed: null };
    db.stored.set(`${row.table}:${row.values.id}`, existing);
    const initial = [...db.stored.entries()];

    const inspected = await preflightSeed(db.client, manifest, false);
    expect(inspected.conflicts).toContain(`${row.key}:existing business values are incompatible`);
    expect(inspected.unchangedKeys).not.toContain(row.key);
    await expect(runSeedWorkflow(mode, manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.some((sql) => /^(BEGIN|COMMIT|INSERT|UPDATE|DELETE)/.test(sql.trimStart()))).toBe(false);
    expect([...db.stored.entries()]).toEqual(initial);
  });

  it('projects monetary scalars as exact text and rejects a difference that JSON numeric parsing would round away', async () => {
    const db = database();
    const row = manifest.find((r) => r.table === 'appeal' && typeof r.values.recovered_aed === 'number' && r.values.recovered_aed > 0)!;
    expect(row).toBeDefined();
    const expected = String(row.values.recovered_aed);
    const precise = `${expected}${expected.includes('.') ? '' : '.'}${'0'.repeat(30)}1`;
    expect(Number(precise)).toBe(row.values.recovered_aed); // Demonstrates the former coercion defect.
    db.stored.set(`${row.table}:${row.values.id}`, { ...row.values, recovered_aed: precise });
    const initial = [...db.stored.entries()];

    const result = await preflightSeed(db.client, manifest, false);
    expect(result.conflicts).toContain(`${row.key}:existing business values are incompatible`);
    const reads = jest.mocked(db.client.query).mock.calls
      .filter(([sql, params]) => sql.startsWith('SELECT to_jsonb(t)') && sql.includes('FROM "appeal"') && params?.includes(row.values.id))
      .map(([sql]) => sql);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read).toContain(`jsonb_build_object('recovered_aed', t."recovered_aed"::text)`);
      expect(read).toContain(`jsonb_build_object('priority_score', t."priority_score"::text)`);
      expect(read).not.toMatch(/COALESCE|NULLIF/);
    }
    await expect(runSeedWorkflow('apply', manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.some((sql) => /^(BEGIN|COMMIT|INSERT|UPDATE|DELETE)/.test(sql.trimStart()))).toBe(false);
    expect([...db.stored.entries()]).toEqual(initial);
  });

  it.each([
    'schema:authorization_request.e_tag:MISSING_SAFE_ADDITIVE',
    'schema:provenance.model_invocation_id:MISMATCHED_SAFE_REPAIR',
    'schema:patient.id:UNSAFE_REQUIRES_DATA_ACTION',
    'schema:unique:rule_version.uniq_rule_version:UNSAFE_REQUIRES_DATA_ACTION',
    'schema:authoritative_verification:unavailable',
  ])('stops actual preflight before business reads and mutations for %s', async (conflict) => {
    const db = database();
    const gate = jest.mocked(inspectAuthoritativeSeedSchema);
    gate.mockResolvedValueOnce([conflict]);
    const inspected = await preflightSeed(db.client, manifest, false);
    expect(inspected).toEqual({ missingKeys: [], unchangedKeys: [], conflicts: [conflict] });
    expect(gate).toHaveBeenLastCalledWith(db.client);
    expect(db.commands.some((sql) => sql.includes('AS visibility_authoritative') || sql.startsWith('SELECT to_jsonb(t)'))).toBe(false);
    gate.mockResolvedValueOnce([conflict]);
    await expect(runSeedWorkflow('apply', manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.some((sql) => /^(BEGIN|COMMIT|INSERT|UPDATE|DELETE)/.test(sql.trimStart()))).toBe(false);
    expect(db.stored.size).toBe(0);
  });

  it.each(Object.keys(EXTENSION_TABLE_COUNTS))('fails closed on conflicting %s rows before any transaction', async (table) => {
    const db = database();
    const row = manifest.find((r) => r.table === table)!;
    db.stored.set(`${table}:${row.values.id}`, { ...row.values, tenant_id: 'wrong-tenant' });
    await expect(runSeedWorkflow('apply', manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it.each(['appeal.appeal_draft', 'denial_case.appeal_draft', 'provenance.rule_ids', 'provenance.model_invocation_id'])('rejects unsupported storage for %s', async (field) => {
    const db = database(); db.badType(field);
    await expect(runSeedWorkflow('apply', manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.some((sql) => sql === 'BEGIN' || sql.startsWith('INSERT'))).toBe(false);
  });

  it('fails closed when a new table is not authoritatively visible', async () => {
    const db = database(); db.hide('provenance');
    await expect(runSeedWorkflow('apply', manifest, adapter, db.client)).rejects.toBeInstanceOf(SeedConflictError);
    expect(db.commands.some((sql) => sql === 'BEGIN')).toBe(false);
  });

  it.each(Object.keys(EXTENSION_TABLE_COUNTS))('checks exact %s values again before commit', async (table) => {
    const db = database();
    for (const row of manifest) db.stored.set(`${row.table}:${row.values.id ?? row.key}`, { ...row.values });
    const row = manifest.find((r) => r.table === table)!;
    db.stored.get(`${table}:${row.values.id}`)!.tenant_id = 'wrong-tenant';
    await expect(assertSeededScenarios(db.client, manifest)).rejects.toThrow(`Post-seed assertion failed: ${row.key}`);
  });

  it('rolls back all inserts if pre-commit verification fails', async () => {
    const db = database();
    const failing: SeedAdapter<SqlClient> = { ...adapter, assert: async (client, rows) => {
      const note = rows.find((r) => r.table === 'consultation_note')!;
      db.stored.get(`consultation_note:${note.values.id}`)!.content_hash = Buffer.alloc(32);
      await assertSeededScenarios(client, rows);
    } };
    await expect(runSeedWorkflow('apply', manifest, failing, db.client)).rejects.toThrow('Post-seed assertion failed');
    expect(db.commands).toContain('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    expect(db.commands.at(-1)).toBe('ROLLBACK');
    expect(db.commands).not.toContain('COMMIT');
    expect(db.stored.size).toBe(0);
  });

  it('uses only exact mapped Prisma columns for every added table and fixture', () => {
    const schema = readFileSync(resolve(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const models = [...schema.matchAll(/model \w+ \{([\s\S]*?)^\}/gm)];
    for (const row of manifest.filter((r) => r.table in EXTENSION_TABLE_COUNTS || r.scenario === 'PAT-001-WP175' || r.table === 'appeal')) {
      const model = models.find((m) => m[1].includes(`@@map("${row.table}")`));
      expect(model).toBeDefined();
      const columns = [...model![1].matchAll(/^\s+(\w+)\s+(?:String|DateTime|Int|Float|Boolean|Decimal|Bytes|Json|QueryStatus|EligibilityOutcome|EncounterType)\??(?:\[\])?([^\n]*)/gm)]
        .map((m) => m[2].match(/@map\("([^"]+)"\)/)?.[1] ?? m[1]);
      for (const column of Object.keys(row.values)) expect(columns).toContain(column);
    }
  });

  it.each([
    ['appeal', 'appeal_draft', { intro: 'incomplete' }],
    ['appeal', 'priority_score', 101],
    ['hical_report', 'recovery_case_id', 'broken'],
    ['complaint_case', 'case_id', 'broken'],
    ['ai_invocation', 'agent_run_id', 'broken'],
    ['provenance', 'model_invocation_id', 'broken'],
    ['documentation_query', 'response_note_id', 'broken'],
    ['consultation_note', 'content_hash', Buffer.alloc(32)],
  ])('rejects broken %s.%s manifest invariants', (table, field, value) => {
    const rows = buildSeedManifest();
    const row = rows.find((r) => r.table === table)!;
    row.values[String(field)] = value;
    expect(() => validateSeedManifest(rows)).toThrow();
  });

  it('preserves HEAD 8396ae1 original note values and signed hashes exactly', () => {
    const notes = manifest.filter((r) => r.table === 'consultation_note' && r.scenario !== 'PAT-001-WP175')
      .map((r) => ({ ...r.values, tenant_id: 'TENANT' }));
    expect(createHash('sha256').update(JSON.stringify(notes)).digest('hex'))
      .toBe('1ea255627cef7d92d03a260c39dc6f0f25e31be0819a926cc6188c20f17bd46d');
  });

  it('serializes JSONB appeal objects and native PostgreSQL text arrays correctly', async () => {
    const client = { query: jest.fn(async () => ({ rows: [], rowCount: 1 })) };
    const appeal = manifest.find((r) => r.table === 'appeal')!;
    await insertSeedRow(client as unknown as SqlClient, appeal);
    const args = (client.query.mock.calls as unknown as [string, unknown[]][])[0][1];
    expect(JSON.parse(String(args[Object.keys(appeal.values).indexOf('appeal_draft')]))).toEqual(appeal.values.appeal_draft);
    const provenance = manifest.find((r) => r.table === 'provenance')!;
    await insertSeedRow(client as unknown as SqlClient, provenance);
    const arrayArgs = (client.query.mock.calls as unknown as [string, unknown[]][])[1][1];
    expect(arrayArgs[Object.keys(provenance.values).indexOf('rule_ids')]).toEqual([]);
  });
});

describe('packaged seeder CLI', () => {
  it('returns help before database setup, including when --apply is supplied', async () => {
    const connect = jest.spyOn(Pool.prototype, 'connect').mockImplementation(() => {
      throw new Error('Help must never connect to a database');
    });
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const previousExitCode = process.exitCode;
    try {
      await runSeedCli(['--help', '--apply', '--url=invalid-url']);
      expect(connect).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Usage: seed-rcm-mock-data'));
      expect(process.exitCode).toBe(previousExitCode);
    } finally {
      connect.mockRestore();
      log.mockRestore();
      process.exitCode = previousExitCode;
    }
  });
});

describe('seeder application-native IAM connection configuration (offline)', () => {
  const iamEnv = { DB_AUTH_MODE: 'iam', DB_HOST: 'example.us-east-1.rds.amazonaws.com',
    DB_PORT: '5432', DB_NAME: 'synthetic', DB_USER: 'synthetic_user', DATABASE_URL: '', AURORA_DATABASE_URL: '' };

  it('selects IAM and reuses the application helper with lazy in-memory tokens and verified TLS', async () => {
    const settings = resolveSeedDatabaseSettings([], iamEnv);
    expect(settings).toEqual({ authMode: 'iam', host: iamEnv.DB_HOST, port: 5432,
      name: iamEnv.DB_NAME, user: iamEnv.DB_USER, region: 'us-east-1' });
    const token = 'synthetic-test-token';
    const signer = { getAuthToken: jest.fn().mockResolvedValue(token) };
    const original = poolConfiguration.createDatabasePoolConfig;
    const helper = jest.spyOn(poolConfiguration, 'createDatabasePoolConfig').mockImplementation((value) => original(value, () => signer));
    try {
      const config = createSeedPoolConfig(settings);
      expect(helper).toHaveBeenCalledWith(settings);
      expect(config.connectionString).toBeUndefined();
      expect(config.ssl).toEqual({ rejectUnauthorized: true });
      expect(signer.getAuthToken).not.toHaveBeenCalled();
      expect(typeof config.password).toBe('function');
      await expect((config.password as () => Promise<string>)()).resolves.toBe(token);
      expect(JSON.stringify(config)).not.toContain(token);
    } finally { helper.mockRestore(); }
  });

  it.each([
    [['--url=postgresql://explicit'], { ...iamEnv, AURORA_DATABASE_URL: 'postgresql://aurora', DATABASE_URL: 'postgresql://database' }, 'postgresql://explicit'],
    [[], { ...iamEnv, AURORA_DATABASE_URL: 'postgresql://aurora', DATABASE_URL: 'postgresql://database' }, 'postgresql://aurora'],
    [[], { ...iamEnv, DATABASE_URL: 'postgresql://database' }, 'postgresql://database'],
  ] as const)('preserves URL precedence and pool behavior (%s)', (args, env, url) => {
    const settings = resolveSeedDatabaseSettings(args, env);
    expect(settings.authMode).toBe('password');
    expect(createSeedPoolConfig(settings)).toEqual({ connectionString: url });
  });

  it.each(['DB_AUTH_MODE', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER'])('fails closed for missing %s with no URL', (missing) => {
    expect(() => resolveSeedDatabaseSettings([], { ...iamEnv, [missing]: '' })).toThrow('Database configuration required');
  });
  it.each(['NaN', '-1', '0', '65536', '5432.5'])('rejects invalid port %s', (DB_PORT) => {
    expect(() => resolveSeedDatabaseSettings([], { ...iamEnv, DB_PORT })).toThrow();
  });
  it('fails closed for entirely missing configuration', () => {
    expect(() => resolveSeedDatabaseSettings([], {})).toThrow('Database configuration required');
  });

  it.each(['iam', 'url'])('never logs tokens, URLs or driver error secrets in %s mode', async (mode) => {
    const secret = 'synthetic-secret-must-not-be-logged';
    const url = `postgresql://test:${secret}@example.invalid/test?password=${secret}`;
    const previousEnv = process.env;
    const previousExitCode = process.exitCode;
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const connect = jest.spyOn(Pool.prototype, 'connect').mockRejectedValue(new Error(`${url} IAM token: ${secret}`) as never);
    const end = jest.spyOn(Pool.prototype, 'end').mockResolvedValue(undefined as never);
    process.env = { ...process.env, ...iamEnv };
    try {
      await runSeedCli(mode === 'url' ? [`--url=${url}`] : []);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(end).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(1);
      const output = JSON.stringify([...log.mock.calls, ...error.mock.calls]);
      expect(output).not.toContain(secret);
      expect(output).not.toContain(url);
      expect(output).toContain(mode === 'iam' ? 'Aurora IAM' : 'URL');
    } finally {
      process.env = previousEnv;
      process.exitCode = previousExitCode;
      log.mockRestore(); error.mockRestore(); connect.mockRestore(); end.mockRestore();
    }
  });

  it('help does not initialize the IAM helper or a connection even with IAM configured', async () => {
    const previousEnv = process.env;
    process.env = { ...process.env, ...iamEnv };
    const helper = jest.spyOn(poolConfiguration, 'createDatabasePoolConfig');
    const connect = jest.spyOn(Pool.prototype, 'connect');
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await runSeedCli(['--help']);
      expect(helper).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    } finally { process.env = previousEnv; helper.mockRestore(); connect.mockRestore(); log.mockRestore(); }
  });
});
