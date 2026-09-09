import {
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
} from '../../scripts/seed-rcm-mock-data';
import { ConsultationNoteStatus } from '../modules/ambient-listening/ambient-listening.enums';
import { LEGAL_NOTE_SECTIONS } from '../modules/clinical-documentation/consultation-note.constants';
import { EligibilityCheckResult, EligibilityOutcome } from '../modules/eligibility/eligibility.types';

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
    const notes = manifest.filter((row) => row.table === 'consultation_note');
    for (const note of notes) {
      const sections = forScenario(manifest, note.scenario, 'note_section');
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
