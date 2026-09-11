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
import { EligibilityService } from './eligibility.service';
import { AuthenticatedUser, EligibilityOutcome, NetworkStatus, VisitType, canProceed } from './eligibility.types';
import { EligibilityRules } from './services/eligibility-rules';
import { buildCaseEligibilityHandoff } from './services/eligibility-case-handoff';
import { persistVisitEligibilityState, toApiEligibilityOutcome } from './services/eligibility-outcome-sync';

/**
 * WP-168: Eligibility Verification at Check-In per Department.
 * Proves Orthopaedics and Physiotherapy never share a check for the same
 * patient/coverage/date, and that Case handoff uses the Visit's own check.
 */
describe('WP-168 department-scoped Eligibility', () => {
  it('runs a separate Eligibility check for Physiotherapy after Orthopaedics on the same day', async () => {
    const fixture = setupDepartmentMatrix();
    const ortho = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'eligible');
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'eligible');

    expect(ortho.id).not.toBe(physio.id);
    expect(ortho.department).toBe('Orthopaedics');
    expect(physio.department).toBe('Physiotherapy');
    expect(ortho.department).not.toBe(physio.department);
    expect(ortho.idempotentReplay).toBe(false);
    expect(physio.idempotentReplay).toBe(false);
    expect(ortho.checks).toHaveLength(4);
    expect(physio.checks).toHaveLength(4);
    expect(fixture.orthoVisit.eligibilityReference).toBe(ortho.id);
    expect(fixture.physioVisit.eligibilityReference).toBe(physio.id);
    expect(fixture.orthoVisit.eligibilityReference).not.toBe(fixture.physioVisit.eligibilityReference);
  });

  it('does not create a duplicate check on repeated read of the same Visit + department', async () => {
    const fixture = setupDepartmentMatrix();
    const first = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'eligible', 'desk-ortho-1');
    const replay = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'inactive_member', 'desk-ortho-1');
    const current = await fixture.service.current('tenant-a', 'visit-ortho');
    expect(replay.id).toBe(first.id);
    expect(replay.idempotentReplay).toBe(true);
    expect(current.id).toBe(first.id);
    expect((await fixture.service.history('tenant-a', 'visit-ortho'))).toHaveLength(1);
  });

  it.each([
    [EligibilityOutcome.ELIGIBLE, true],
    [EligibilityOutcome.BYPASSED, true],
    [EligibilityOutcome.PENDING, false],
    [EligibilityOutcome.NOT_ELIGIBLE, false],
    [EligibilityOutcome.AMBIGUOUS, false],
  ] as const)('outcome %s → canProceed=%s', (outcome, expected) => {
    expect(canProceed(outcome)).toBe(expected);
  });

  it('parks PENDING on Orthopaedics without leaking into Physiotherapy', async () => {
    const fixture = setupDepartmentMatrix();
    const pending = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'timeout');
    expect(pending.outcome).toBe(EligibilityOutcome.PENDING);
    expect(canProceed(pending.outcome)).toBe(false);
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'eligible');
    expect(physio.outcome).toBe(EligibilityOutcome.ELIGIBLE);
    expect(physio.id).not.toBe(pending.id);
    expect((await fixture.service.current('tenant-a', 'visit-ortho')).outcome).toBe(EligibilityOutcome.PENDING);
  });

  it('routes AMBIGUOUS to Human Review for the correct department only', async () => {
    const fixture = setupDepartmentMatrix();
    const ambiguous = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'multiple_records');
    expect(ambiguous.outcome).toBe(EligibilityOutcome.AMBIGUOUS);
    const inbox = await fixture.service.reviewerInbox('tenant-a');
    expect(inbox).toEqual([expect.objectContaining({
      visitId: 'visit-ortho',
      eligibilityCheckId: ambiguous.id,
      department: 'Orthopaedics',
      serviceDate: '2026-08-24',
      coverageId: 'coverage-a',
    })]);
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'eligible');
    const resolved = await fixture.service.resolve(
      'tenant-a', 'visit-ortho', ambiguous.candidates[0].id, fixture.user, 'Ortho match',
      ambiguous.id,
    );
    expect(resolved.outcome).toBe(EligibilityOutcome.ELIGIBLE);
    expect(resolved.id).not.toBe(ambiguous.id);
    expect((await fixture.service.history('tenant-a', 'visit-ortho')).map((row) => row.id))
      .toEqual([resolved.id, ambiguous.id]);
    expect((await fixture.service.current('tenant-a', 'visit-physio')).id).toBe(physio.id);
    expect((await fixture.service.current('tenant-a', 'visit-physio')).outcome).toBe(EligibilityOutcome.ELIGIBLE);
  });

  it('does not let an Orthopaedics bypass authorize Physiotherapy', async () => {
    const fixture = setupDepartmentMatrix({ orthoVisitType: VisitType.EMERGENCY });
    await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'timeout');
    const bypass = await fixture.service.bypass('tenant-a', 'visit-ortho', 'Trauma activation required now.', fixture.user);
    expect(bypass).toMatchObject({ visitId: 'visit-ortho' });
    expect(toApiEligibilityOutcome(fixture.orthoVisit.eligibilityState)).toBe(EligibilityOutcome.BYPASSED);
    expect(canProceed(EligibilityOutcome.BYPASSED)).toBe(true);
    expect(toApiEligibilityOutcome(fixture.physioVisit.eligibilityState)).toBe(EligibilityOutcome.PENDING);
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'inactive_member');
    expect(physio.outcome).toBe(EligibilityOutcome.NOT_ELIGIBLE);
    expect(canProceed(physio.outcome)).toBe(false);
    expect(fixture.physioVisit.eligibilityReference).toBe(physio.id);
    expect(fixture.physioVisit.eligibilityReference).not.toBe(fixture.orthoVisit.eligibilityReference);
  });

  it('hands Case/Claim the Physiotherapy check E2, not Orthopaedics E1', async () => {
    const fixture = setupDepartmentMatrix();
    const e1 = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'eligible');
    const e2 = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'eligible');
    const handoff = buildCaseEligibilityHandoff(
      {
        id: fixture.physioVisit.id,
        department: fixture.physioVisit.department,
        eligibilityReference: fixture.physioVisit.eligibilityReference,
        eligibilityState: fixture.physioVisit.eligibilityState,
      },
      {
        id: e2.id,
        visitId: e2.visitId,
        department: e2.department,
        outcome: e2.outcome,
        caseId: e2.caseId,
      },
    );
    expect(handoff.eligibilityReference).toBe(e2.id);
    expect(handoff.eligibilityReference).not.toBe(e1.id);
    expect(handoff.department).toBe('Physiotherapy');
  });

  it('runs Eligibility without requiring a Case', async () => {
    const fixture = setupDepartmentMatrix();
    const result = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'eligible');
    expect(result.caseId).toBeNull();
  });

  it('rejects cross-tenant Eligibility access without leaking existence', async () => {
    const fixture = setupDepartmentMatrix();
    await expect(
      fixture.service.run('tenant-b', 'visit-ortho', { ...fixture.user, tenant: { id: 'tenant-b', name: 'B', slug: 'b' } }, 'eligible'),
    ).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND' });
    await expect(fixture.service.current('tenant-b', 'visit-physio')).rejects.toMatchObject({ code: 'VISIT_NOT_FOUND' });
  });

  it('keeps Eligibility history intact across department-scoped Visits', async () => {
    const fixture = setupDepartmentMatrix();
    const first = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'eligible');
    const second = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'inactive_member');
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'eligible');
    expect((await fixture.service.history('tenant-a', 'visit-ortho')).map((item) => item.id)).toEqual([second.id, first.id]);
    expect((await fixture.service.history('tenant-a', 'visit-physio')).map((item) => item.id)).toEqual([physio.id]);
  });

  it('keeps PENDING retries tied to the correct department Visit', async () => {
    const fixture = setupDepartmentMatrix();
    const first = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'timeout');
    const second = await fixture.service.run('tenant-a', 'visit-ortho', fixture.user, 'timeout');
    expect(first.retry).toMatchObject({ attempt: 1 });
    expect(second.retry).toMatchObject({ attempt: 2 });
    const physio = await fixture.service.run('tenant-a', 'visit-physio', fixture.user, 'timeout');
    expect(physio.retry).toMatchObject({ attempt: 1 });
    expect(physio.id).not.toBe(second.id);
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
    const now = new Date(Date.now() + sequence);
    if (!row['createdAt']) row['createdAt'] = now;
    row['updatedAt'] = now;
    if (this.target === EligibilityBypass && !row['bypassedAt']) row['bypassedAt'] = now;
    const index = this.rows.findIndex((item) => (item as T & { id?: string }).id === row['id']);
    if (index >= 0) this.rows[index] = value; else this.rows.push(value);
    return value;
  }

  async findOne(options: unknown): Promise<T | null> {
    const typed = options as { where?: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> };
    return this.sorted(this.rows.filter((row) => matches(row, typed.where ?? {})), typed.order)[0] ?? null;
  }

  async find(options: unknown = {}): Promise<T[]> {
    const typed = options as { where?: Record<string, unknown> | Array<Record<string, unknown>>; order?: Record<string, 'ASC' | 'DESC'> };
    const where = typed.where;
    let rows = this.rows;
    if (Array.isArray(where)) {
      rows = this.rows.filter((row) => where.some((clause) => matches(row, clause)));
    } else if (where) {
      rows = this.rows.filter((row) => matches(row, where));
    }
    return this.sorted(rows, typed.order);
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

function setupDepartmentMatrix(options: { orthoVisitType?: VisitType } = {}) {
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
  const orthoVisit = Object.assign(new Visit(), {
    id: 'visit-ortho', tenantId: 'tenant-a', patientId: patient.id, patient, coverageId: coverage.id, coverage,
    facilityId: 'FAC-A', department: 'Orthopaedics', departmentKey: 'orthopaedics',
    visitType: options.orthoVisitType ?? VisitType.SCHEDULED, requestedCptCode: '99213',
    serviceDescription: 'Established patient visit', benefitCategory: 'Evaluation and Management',
    serviceContextSource: 'MANUAL', registeredOn: '2026-08-24', checkedInAt: new Date('2026-08-24T08:00:00Z'),
    checkedInBy: 'user-a', eligibilityState: persistVisitEligibilityState(EligibilityOutcome.PENDING) as EligibilityOutcome, eligibilityReference: null,
    bypassReason: null, bypassReconciledAt: null, closedAt: null, createdAt: new Date('2026-08-24T08:00:00Z'),
    updatedAt: new Date('2026-08-24T08:00:00Z'),
  });
  const physioVisit = Object.assign(new Visit(), {
    id: 'visit-physio', tenantId: 'tenant-a', patientId: patient.id, patient, coverageId: coverage.id, coverage,
    facilityId: 'FAC-A', department: 'Physiotherapy', departmentKey: 'physiotherapy',
    visitType: VisitType.SCHEDULED, requestedCptCode: '97110',
    serviceDescription: 'Therapeutic exercises', benefitCategory: 'Medicine',
    serviceContextSource: 'MANUAL', registeredOn: '2026-08-24', checkedInAt: new Date('2026-08-24T11:00:00Z'),
    checkedInBy: 'user-a', eligibilityState: persistVisitEligibilityState(EligibilityOutcome.PENDING) as EligibilityOutcome, eligibilityReference: null,
    bypassReason: null, bypassReconciledAt: null, closedAt: null, createdAt: new Date('2026-08-24T11:00:00Z'),
    updatedAt: new Date('2026-08-24T11:00:00Z'),
  });
  const classes: EntityClass[] = [Visit, EligibilityCheck, EligibilityCheckItem, EligibilityBenefit, EligibilityCandidate, EligibilityBypass, EligibilityReview, EligibilityRoutingIntent];
  const repos = new Map<EntityClass, MemoryRepository<object>>();
  for (const entity of classes) {
    repos.set(entity, new MemoryRepository(entity, entity === Visit ? [orthoVisit, physioVisit] : []));
  }
  const manager = { getRepository: (target: EntityClass) => repos.get(target) } as unknown as EntityManager;
  const dataSource = { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager) } as unknown as DataSource;
  const values: Record<string, string> = {
    PAYER_PROVIDER: 'mock', DEPLOYMENT_ENVIRONMENT: 'test', ELIGIBILITY_QA_MODE: 'true',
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
  const user: AuthenticatedUser = {
    id: 'user-a', email: 'qa@medexa.local', tenant: { id: 'tenant-a', name: 'A', slug: 'a' },
    role: { name: 'ADMIN' }, permissions: ['eligibility:read', 'eligibility:run', 'eligibility:bypass'],
  };
  return { service, repos, orthoVisit, physioVisit, user, enqueueAgentTask };
}

function matches(row: object, where: Record<string, unknown>): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, expected]) => {
    if (expected instanceof FindOperator) {
      if (expected.type === 'isNull') return record[key] === null;
      if (expected.type === 'in') {
        const values = findOperatorValues(expected);
        return Array.isArray(values) && values.includes(record[key]);
      }
      return false;
    }
    return record[key] === expected;
  });
}

function findOperatorValues(operator: FindOperator<unknown>): unknown {
  return (operator as unknown as { value: unknown }).value;
}

function compare(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  return left < right ? -1 : 1;
}

let sequence = 0;
function randomId(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}
