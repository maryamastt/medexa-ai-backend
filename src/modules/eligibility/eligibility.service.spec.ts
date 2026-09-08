import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, FindOperator, Repository } from 'typeorm';
import { SqsClient } from '../../infrastructure/queue/sqs.client';
import { Coverage } from '../encounters/entities/coverage.entity';
import { Patient } from '../encounters/entities/patient.entity';
import { Payer } from '../encounters/entities/payer.entity';
import { Visit } from '../encounters/entities/visit.entity';
import { EdchPayerAdapter } from './adapters/edch-payer.adapter';
import { MockPayerAdapter } from './adapters/mock-payer.adapter';
import { PayerAdapterFactory } from './adapters/payer-adapter.factory';
import { EligibilityBenefit } from './entities/eligibility-benefit.entity';
import { EligibilityBypass } from './entities/eligibility-bypass.entity';
import { EligibilityCandidate } from './entities/eligibility-candidate.entity';
import { EligibilityCheckItem } from './entities/eligibility-check-item.entity';
import { EligibilityCheck } from './entities/eligibility-check.entity';
import { EligibilityReview } from './entities/eligibility-review.entity';
import { EligibilityRoutingIntent } from './entities/eligibility-routing-intent.entity';
import { EligibilityError } from './eligibility.error';
import { EligibilityService } from './eligibility.service';
import { AuthenticatedUser, EligibilityCheckResult, EligibilityOutcome, NetworkStatus, VisitType } from './eligibility.types';
import { EligibilityRules } from './services/eligibility-rules';

describe('EligibilityService transactional behavior', () => {
  it.each([
    ['eligible', EligibilityOutcome.ELIGIBLE],
    ['inactive_member', EligibilityOutcome.NOT_ELIGIBLE],
    ['multiple_records', EligibilityOutcome.AMBIGUOUS],
    ['timeout', EligibilityOutcome.PENDING],
  ])('persists the %s scenario with exact response mapping', async (scenario, outcome) => {
    const fixture = setup();
    const result = await fixture.service.run('tenant-a', 'visit-a', fixture.user, scenario);
    expect(result.outcome).toBe(outcome);
    expect(result.idempotentReplay).toBe(false);
    expect(result.checks).toHaveLength(4);
    expect(result).toMatchObject({
      visitId: 'visit-a', department: 'Radiology', caseId: null,
      deductible: { currency: 'AED' }, coverageInForce: expect.any(Object),
      fhir: { resourceType: 'CoverageEligibilityResponse', disposition: outcome }, source: 'MOCK',
    });
    expect(fixture.repos.get(EligibilityCheck)?.rows).toHaveLength(1);
  });

  it('maps benefits with string Money shapes and preserves unknown null values', async () => {
    const fixture = setup();
    await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'missing_benefit_value');
    const benefits = await fixture.service.benefits('tenant-a', 'visit-a');
    expect(benefits).toEqual([expect.objectContaining({
      copay: { amount: '50.00', currency: 'AED' },
      remaining: { amount: null, currency: 'AED' }, sourceReference: 'MOCK-BENEFIT-RULE',
    })]);
  });

  it('replays the same Idempotency-Key and appends history without a key', async () => {
    const fixture = setup();
    const first = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'eligible', 'desk-1');
    const replay = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'inactive_member', 'desk-1');
    const rerun = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'inactive_member');
    expect(replay.id).toBe(first.id);
    expect(replay.idempotentReplay).toBe(true);
    expect(rerun.id).not.toBe(first.id);
    expect((await fixture.service.history('tenant-a', 'visit-a')).map((item) => item.id)).toEqual([rerun.id, first.id]);
    expect((await fixture.service.current('tenant-a', 'visit-a')).id).toBe(rerun.id);
  });

  it('exposes ambiguous candidates and resolves only a candidate belonging to the current result', async () => {
    const fixture = setup();
    const ambiguous = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'multiple_records');
    expect(ambiguous.candidates).toHaveLength(2);
    await expect(fixture.service.resolve('tenant-a', 'visit-a', '00000000-0000-0000-0000-000000000000', fixture.user, '')).rejects.toMatchObject({ code: 'CANDIDATE_NOT_FOUND' });
    const resolved = await fixture.service.resolve('tenant-a', 'visit-a', ambiguous.candidates[0].id, fixture.user, 'Verified payer record');
    expect(resolved.outcome).toBe(EligibilityOutcome.ELIGIBLE);
    expect(resolved.readinessScore).toBe(100);
    expect(resolved.checks.every((item) => item.result === EligibilityCheckResult.PASS)).toBe(true);
    expect((resolved.fhir.extension as Array<Record<string, unknown>>).some((item) => item.valueString === EligibilityOutcome.ELIGIBLE)).toBe(true);
  });

  it('rejects resolve when current eligibility is not ambiguous', async () => {
    const fixture = setup();
    await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'eligible');
    await expect(fixture.service.resolve('tenant-a', 'visit-a', '00000000-0000-0000-0000-000000000000', fixture.user, '')).rejects.toMatchObject({ code: 'NOT_AMBIGUOUS' });
  });

  it('persists pending retry metadata with exponential attempt progression', async () => {
    const fixture = setup();
    const first = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'timeout');
    const second = await fixture.service.run('tenant-a', 'visit-a', fixture.user, 'timeout');
    expect(first.retry).toMatchObject({ attempt: 1, backoffSeconds: 30, errorCode: 'PAYER_TIMEOUT' });
    expect(second.retry).toMatchObject({ attempt: 2, backoffSeconds: 60, errorCode: 'PAYER_TIMEOUT' });
    expect((await fixture.service.current('tenant-a', 'visit-a')).outcome).toBe(EligibilityOutcome.PENDING);
  });

  it('enforces emergency-only, meaningful, single-open bypass semantics', async () => {
    const scheduled = setup();
    await expect(scheduled.service.bypass('tenant-a', 'visit-a', 'Emergency stabilization', scheduled.user)).rejects.toMatchObject({ code: 'EMERGENCY_ONLY' });
    const emergency = setup({ visitType: VisitType.EMERGENCY });
    await expect(emergency.service.bypass('tenant-a', 'visit-a', '   ', emergency.user)).rejects.toMatchObject({ code: 'JUSTIFICATION_REQUIRED' });
    const bypass = await emergency.service.bypass('tenant-a', 'visit-a', 'Emergency stabilization cannot wait.', emergency.user);
    expect(bypass).toMatchObject({ visitId: 'visit-a', authorizedBy: emergency.user.id, reconciledAt: null });
    const current = await emergency.service.current('tenant-a', 'visit-a');
    expect(current.outcome).toBe(EligibilityOutcome.BYPASSED);
    expect(current.checks).toHaveLength(4);
    expect(current.checks.every((item) => item.result === EligibilityCheckResult.PENDING)).toBe(true);
    await expect(emergency.service.bypass('tenant-a', 'visit-a', 'Second bypass attempt', emergency.user)).rejects.toMatchObject({ code: 'BYPASS_ALREADY_ACTIVE' });
  });

  it('requires an open bypass, keeps it open while pending, and closes it on a definitive result', async () => {
    const noBypass = setup({ visitType: VisitType.EMERGENCY });
    await expect(noBypass.service.reconcile('tenant-a', 'visit-a', noBypass.user, 'eligible')).rejects.toMatchObject({ code: 'NO_OPEN_BYPASS' });
    const fixture = setup({ visitType: VisitType.EMERGENCY });
    await fixture.service.bypass('tenant-a', 'visit-a', 'Emergency stabilization required', fixture.user);
    const pending = await fixture.service.reconcile('tenant-a', 'visit-a', fixture.user, 'timeout');
    expect(pending.outcome).toBe(EligibilityOutcome.PENDING);
    expect((fixture.repos.get(EligibilityBypass)?.rows[0] as EligibilityBypass).reconciledAt).toBeNull();
    const definitive = await fixture.service.reconcile('tenant-a', 'visit-a', fixture.user, 'eligible');
    expect(definitive.outcome).toBe(EligibilityOutcome.ELIGIBLE);
    expect((fixture.repos.get(EligibilityBypass)?.rows[0] as EligibilityBypass).reconciledAt).toBeInstanceOf(Date);
    expect(await fixture.service.history('tenant-a', 'visit-a')).toHaveLength(3);
  });

  it('returns NOT_FOUND for a cross-tenant visit without leaking existence', async () => {
    const fixture = setup();
    await expect(fixture.service.run('tenant-b', 'visit-a', { ...fixture.user, tenant: { id: 'tenant-b', name: 'B', slug: 'b' } }, 'eligible')).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND' });
  });

  it('QA forcing requires all three gates and production ignores markers and headers', () => {
    const enabled = setup();
    enabled.visit.coverage!.planName = 'MEDEXA-QA-SCENARIO-NOT-ELIGIBLE';
    expect(enabled.service.qaScenariosEnabled()).toBe(true);
    expect(enabled.service.scenarioAllowed('inactive_member', enabled.visit)).toBe('eligible');
    const production = setup({ environment: 'production' });
    production.visit.coverage!.planName = 'MEDEXA-QA-SCENARIO-NOT-ELIGIBLE';
    expect(production.service.qaScenariosEnabled()).toBe(false);
    expect(production.service.scenarioAllowed('inactive_member', production.visit)).toBe('eligible');
  });

  it('dispatches one metadata-only EDCH task after persistence and not on pending replay', async () => {
    const fixture = setup({ provider: 'edch' });
    const first = await fixture.service.run('tenant-a', 'visit-a', fixture.user);
    const replay = await fixture.service.run('tenant-a', 'visit-a', fixture.user);
    expect(first.outcome).toBe(EligibilityOutcome.PENDING);
    expect(replay.idempotentReplay).toBe(true);
    expect(fixture.enqueueAgentTask).toHaveBeenCalledTimes(1);
    expect(fixture.enqueueAgentTask).toHaveBeenCalledWith({
      kind: 'edch.eligibility.enquiry', tenantId: 'tenant-a', visitId: 'visit-a',
      eligibilityCheckId: first.id, operation: 'ELIGIBILITY',
    });
    expect(JSON.stringify(fixture.enqueueAgentTask.mock.calls)).not.toContain('Synthetic Patient');
  });
});

type EntityClass<T extends object = object> = new () => T;

class MemoryRepository<T extends object> {
  readonly rows: T[];
  constructor(private readonly target: EntityClass<T>, initial: T[] = []) { this.rows = initial; }

  create(value: Partial<T>): T { return Object.assign(new this.target(), value); }

  async save(value: T | T[]): Promise<T | T[]> {
    if (Array.isArray(value)) { for (const item of value) await this.save(item); return value; }
    const row = value as Record<string, unknown>;
    if (!row['id']) row['id'] = randomId();
    // Always advance so createdAt DESC history stays deterministic when Date.now() collides.
    sequence += 1;
    const now = new Date(Date.now() + sequence);
    const index = this.rows.findIndex((item) => (item as T & { id?: string }).id === row['id']);
    if (index >= 0) {
      row['updatedAt'] = now;
      this.rows[index] = value;
    } else {
      row['createdAt'] = now;
      row['updatedAt'] = now;
      if (this.target === EligibilityBypass && !row['bypassedAt']) row['bypassedAt'] = now;
      this.rows.push(value);
    }
    return value;
  }

  async findOne(options: unknown): Promise<T | null> {
    const typed = options as { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> };
    return this.sorted(this.rows.filter((row) => matches(row, typed.where ?? {})), typed.order)[0] ?? null;
  }

  async find(options: unknown = {}): Promise<T[]> {
    const typed = options as { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> };
    return this.sorted(this.rows.filter((row) => matches(row, typed.where ?? {})), typed.order);
  }

  async update(criteria: unknown, partial: Partial<T>): Promise<{ affected: number }> {
    const where = criteria as Record<string, unknown>;
    const rows = this.rows.filter((row) => matches(row, where));
    rows.forEach((row) => Object.assign(row, partial, { updatedAt: new Date() }));
    return { affected: rows.length };
  }

  private sorted(rows: T[], order?: Record<string, 'ASC' | 'DESC'>): T[] {
    const copy = [...rows];
    if (!order) return copy;
    const [key, direction] = Object.entries(order)[0];
    return copy.sort((a, b) => compare((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]) * (direction === 'DESC' ? -1 : 1));
  }
}

function setup(options: { visitType?: VisitType; environment?: string; provider?: string } = {}) {
  const patient = Object.assign(new Patient(), {
    id: 'patient-a', tenantId: 'tenant-a', emiratesId: '784-synthetic', fullName: 'Synthetic Patient',
    mrn: 'MRN-A', dateOfBirth: '1990-01-01', gender: 'Male', fhirPatientId: null,
  });
  const payer = Object.assign(new Payer(), { id: 'payer-a', payerCode: 'MOCK', name: 'Mock Payer', active: true });
  const coverage: Coverage = Object.assign(new Coverage(), {
    id: 'coverage-a', tenantId: 'tenant-a', patientId: patient.id, patient, payerId: payer.id, payer,
    memberId: 'MEMBER-A', policyNumber: 'POLICY-A', planName: null, networkStatus: NetworkStatus.UNKNOWN,
    effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', deductibleAed: '1000.00',
    deductibleRemainingAed: '400.00', referralRequired: false, status: 'ACTIVE', fhirCoverageId: null,
  });
  const visit = Object.assign(new Visit(), {
    id: 'visit-a', tenantId: 'tenant-a', patientId: patient.id, patient, coverageId: coverage.id, coverage,
    facilityId: 'FAC-A', department: 'Radiology', departmentKey: 'radiology',
    visitType: options.visitType ?? VisitType.SCHEDULED, requestedCptCode: '99213',
    serviceDescription: 'Established patient visit', benefitCategory: 'Evaluation and Management',
    serviceContextSource: 'MANUAL', registeredOn: '2026-08-24', checkedInAt: new Date('2026-08-24T08:00:00Z'),
    checkedInBy: 'user-a', eligibilityState: EligibilityOutcome.PENDING, eligibilityReference: null,
    bypassReason: null, bypassReconciledAt: null, closedAt: null, createdAt: new Date('2026-08-24T08:00:00Z'),
    updatedAt: new Date('2026-08-24T08:00:00Z'),
  });
  const classes: EntityClass[] = [Visit, EligibilityCheck, EligibilityCheckItem, EligibilityBenefit, EligibilityCandidate, EligibilityBypass, EligibilityReview, EligibilityRoutingIntent];
  const repos = new Map<EntityClass, MemoryRepository<object>>();
  for (const entity of classes) repos.set(entity, new MemoryRepository(entity, entity === Visit ? [visit] : []));
  const manager = { getRepository: (target: EntityClass) => repos.get(target) } as unknown as EntityManager;
  const dataSource = { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager) } as unknown as DataSource;
  const values: Record<string, string> = {
    PAYER_PROVIDER: options.provider ?? 'mock', DEPLOYMENT_ENVIRONMENT: options.environment ?? 'test', ELIGIBILITY_QA_MODE: 'true',
  };
  const config = { get: (key: string) => values[key] } as ConfigService;
  const adapters = new PayerAdapterFactory(config, new MockPayerAdapter(), new EdchPayerAdapter());
  const enqueueAgentTask = jest.fn(async () => ({ messageId: 'stub-1', stub: true, body: {} }));
  const service = new EligibilityService(
    dataSource, config, adapters, new EligibilityRules(), { enqueueAgentTask } as unknown as SqsClient,
    repos.get(Visit) as unknown as Repository<Visit>,
    repos.get(EligibilityCheck) as unknown as Repository<EligibilityCheck>,
    repos.get(EligibilityCheckItem) as unknown as Repository<EligibilityCheckItem>,
    repos.get(EligibilityBenefit) as unknown as Repository<EligibilityBenefit>,
    repos.get(EligibilityCandidate) as unknown as Repository<EligibilityCandidate>,
    repos.get(EligibilityBypass) as unknown as Repository<EligibilityBypass>,
    repos.get(EligibilityReview) as unknown as Repository<EligibilityReview>,
  );
  const user: AuthenticatedUser = { id: 'user-a', email: 'qa@medexa.local', tenant: { id: 'tenant-a', name: 'A', slug: 'a' }, role: { name: 'ADMIN' }, permissions: ['eligibility:read', 'eligibility:run', 'eligibility:bypass'] };
  return { service, repos, visit, user, enqueueAgentTask };
}

function matches(row: object, where: Record<string, unknown>): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, expected]) => {
    if (expected instanceof FindOperator) return expected.type === 'isNull' ? record[key] === null : false;
    return record[key] === expected;
  });
}

function compare(left: unknown, right: unknown): number {
  const a = left instanceof Date ? left.getTime() : String(left);
  const b = right instanceof Date ? right.getTime() : String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

let sequence = 0;
function randomId(): string { sequence += 1; return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`; }
