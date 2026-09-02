import { IsNull } from 'typeorm';
import { EligibilityError } from '../eligibility/eligibility.error';
import { VisitType } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Visit } from './entities/visit.entity';
import { VisitService } from './visit.service';

jest.mock('../../infrastructure/database/phi-crypto', () => ({
  hashPhi: (value: string) => `hash:${value}`,
}));

describe('VisitService WP-168 department scoping', () => {
  it('creates distinct Visits for Orthopaedics and Physiotherapy on the same day', async () => {
    const fixture = setup();
    const ortho = await fixture.service.create('tenant-a', 'user-a', dto('Orthopaedics', '99213'));
    const physio = await fixture.service.create('tenant-a', 'user-a', dto('Physiotherapy', '97110'));
    expect(ortho.reused).toBe(false);
    expect(physio.reused).toBe(false);
    expect(ortho.visit.id).not.toBe(physio.visit.id);
    expect(ortho.visit.department).toBe('Orthopaedics');
    expect(physio.visit.department).toBe('Physiotherapy');
    expect(ortho.visit.departmentKey).toBe('orthopaedics');
    expect(physio.visit.departmentKey).toBe('physiotherapy');
  });

  it('reuses the same Visit + department on refresh instead of creating a duplicate', async () => {
    const fixture = setup();
    const first = await fixture.service.create('tenant-a', 'user-a', dto('Orthopaedics', '99213'));
    const second = await fixture.service.create('tenant-a', 'user-a', dto('Orthopaedics', '99213'));
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.visit.id).toBe(first.visit.id);
    expect(fixture.visits.rows).toHaveLength(1);
  });

  it('requires department', async () => {
    const fixture = setup();
    await expect(fixture.service.create('tenant-a', 'user-a', dto('   ', '99213')))
      .rejects.toBeInstanceOf(EligibilityError);
  });

  it('rejects invalid Emirates ID', async () => {
    const fixture = setup();
    await expect(fixture.service.create('tenant-a', 'user-a', { ...dto('Orthopaedics', '99213'), emiratesId: 'invalid' }))
      .rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('requires coverage unless self-pay', async () => {
    const fixture = setup();
    await expect(fixture.service.create('tenant-a', 'user-a', { ...dto('Orthopaedics', '99213'), coverageId: undefined }))
      .rejects.toMatchObject({ code: 'DOMAIN_RULE_VIOLATION' });
  });
});

function dto(department: string, serviceType: string): CreateVisitDto {
  return {
    emiratesId: '784-1990-1234567-1',
    coverageId: 'coverage-a',
    facilityId: 'FAC-A',
    department,
    visitType: VisitType.SCHEDULED,
    serviceType,
    serviceContextSource: 'MANUAL',
  };
}

function setup() {
  const patient = Object.assign(new Patient(), {
    id: 'patient-a', tenantId: 'tenant-a', emiratesIdHash: 'hash:784-1990-1234567-1',
  });
  const coverage = Object.assign(new Coverage(), {
    id: 'coverage-a', tenantId: 'tenant-a', patientId: patient.id, payer: null,
  });
  const facility = Object.assign(new Facility(), {
    id: 'facility-a', tenantId: 'tenant-a', code: 'FAC-A', name: 'Clinic', active: true,
  });
  const visits = memoryRepo<Visit>(Visit);
  const patients = memoryRepo(Patient, [patient]);
  const coverages = memoryRepo(Coverage, [coverage]);
  const facilities = memoryRepo(Facility, [facility]);
  const service = new VisitService(
    visits as never,
    patients as never,
    coverages as never,
    facilities as never,
  );
  return { service, visits };
}

function isNullOperator(value: unknown): boolean {
  return value === IsNull()
    || (typeof value === 'object' && value !== null && 'type' in value && (value as { type: string }).type === 'isNull');
}

function memoryRepo<T extends object>(target: new () => T, initial: T[] = []) {
  const rows = [...initial];
  return {
    rows,
    create: (value: Partial<T>) => Object.assign(new target(), value),
    save: async (value: T) => {
      const row = value as T & { id?: string };
      if (!row.id) row.id = `visit-${rows.length + 1}`;
      const index = rows.findIndex((item) => (item as { id?: string }).id === row.id);
      if (index >= 0) rows[index] = value; else rows.push(value);
      return value;
    },
    findOne: async (options: { where?: Record<string, unknown> }) => {
      const where = options.where ?? {};
      return rows.find((row) => Object.entries(where).every(([key, expected]) => {
        const actual = (row as Record<string, unknown>)[key];
        if (isNullOperator(expected)) return actual == null;
        return actual === expected;
      })) ?? null;
    },
    find: async () => rows,
  };
}
