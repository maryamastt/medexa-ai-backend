import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Repository } from 'typeorm';
import { VisitType } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { VisitService } from './visit.service';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Visit } from './entities/visit.entity';

describe('Visit creation contract', () => {
  const visitRows: Visit[] = [];
  const findVisit = async (
    options?: { where?: Record<string, unknown> },
  ): Promise<Visit | null> => {
    const where = options?.where ?? {};
    return visitRows.find((row) => Object.entries(where).every(([key, expected]) =>
      (row as unknown as Record<string, unknown>)[key] === expected,
    )) ?? null;
  };
  const visits = {
    findOne: jest.fn(findVisit),
    findOneOrFail: jest.fn(async (options?: { where?: Record<string, unknown> }) => {
      const found = await findVisit(options);
      if (!found) throw new Error('Visit not found');
      return found;
    }),
    create: jest.fn((value: Partial<Visit>) => Object.assign(new Visit(), value, {
      id: value.id ?? '00000000-0000-4000-8000-000000000004',
    })),
    query: jest.fn(async (_sql: string, params: unknown[] = []) => {
      const row = Object.assign(new Visit(), {
        id: String(params[0]),
        tenantId: String(params[1]),
        patientId: String(params[2]),
        coverageId: params[3] == null ? null : String(params[3]),
        facilityId: String(params[4]),
        department: String(params[5]),
        departmentKey: String(params[6]),
        visitType: params[7],
        requestedCptCode: String(params[8]),
        serviceDescription: String(params[9]),
        benefitCategory: String(params[10]),
        serviceContextSource: String(params[11]),
        registeredOn: String(params[12]),
        checkedInAt: new Date(String(params[13])),
        checkedInBy: String(params[14]),
        eligibilityState: params[15],
        eligibilityReference: params[16],
        bypassReason: params[17],
        bypassReconciledAt: params[18],
        closedAt: params[19],
        createdBy: String(params[20]),
        updatedBy: String(params[21]),
        createdAt: new Date(String(params[22])),
        updatedAt: new Date(String(params[23])),
      });
      visitRows.push(row);
    }),
    save: jest.fn(async (value: Visit) => value),
  };
  const patients = { findOne: jest.fn() };
  const coverages = { findOne: jest.fn() };
  const facilities = { findOne: jest.fn() };
  const service = new VisitService(
    visits as unknown as Repository<Visit>,
    patients as unknown as Repository<Patient>,
    coverages as unknown as Repository<Coverage>,
    facilities as unknown as Repository<Facility>,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    visitRows.length = 0;
    facilities.findOne.mockResolvedValue(Object.assign(new Facility(), {
      code: 'QA-FACILITY', tenantId: 'tenant-a', active: true,
    }));
    patients.findOne.mockResolvedValue(Object.assign(new Patient(), {
      id: '00000000-0000-4000-8000-000000000001', tenantId: 'tenant-a',
    }));
    coverages.findOne.mockResolvedValue(Object.assign(new Coverage(), {
      id: '00000000-0000-4000-8000-000000000002',
      patientId: '00000000-0000-4000-8000-000000000001',
      tenantId: 'tenant-a',
    }));
  });

  it('persists a valid service description within the 600-character contract', async () => {
    const description = 'S'.repeat(586);
    const result = await service.create(
      'tenant-a',
      '00000000-0000-4000-8000-000000000003',
      Object.assign(new CreateVisitDto(), {
        emiratesId: '784-1990-0000000-0',
        coverageId: '00000000-0000-4000-8000-000000000002',
        facilityId: 'QA-FACILITY',
        department: 'General Medicine',
        visitType: VisitType.SCHEDULED,
        serviceType: `99213 - ${description}`,
        serviceContextSource: 'MANUAL',
      }),
    );

    expect(visits.findOne).toHaveBeenCalled();
    expect(result.reused).toBe(false);
    expect(result.visit.requestedCptCode).toBe('99213');
    expect(result.visit.serviceDescription).toBe(description);
    expect(result.visit.serviceDescription).toHaveLength(586);
    expect(visits.query).toHaveBeenCalledTimes(1);
  });

  it('reuses an existing Visit for the same patient/department/CPT/day', async () => {
    const existing = Object.assign(new Visit(), {
      id: '00000000-0000-4000-8000-000000000099',
      tenantId: 'tenant-a',
      patientId: '00000000-0000-4000-8000-000000000001',
      coverageId: '00000000-0000-4000-8000-000000000002',
      department: 'General Medicine',
      departmentKey: 'general medicine',
      registeredOn: new Date().toISOString().slice(0, 10),
      requestedCptCode: '99213',
      serviceDescription: 'Established patient outpatient visit',
    });
    visitRows.push(existing);

    const result = await service.create(
      'tenant-a',
      '00000000-0000-4000-8000-000000000003',
      Object.assign(new CreateVisitDto(), {
        emiratesId: '784-1990-0000000-0',
        coverageId: '00000000-0000-4000-8000-000000000002',
        facilityId: 'QA-FACILITY',
        department: 'General Medicine',
        visitType: VisitType.SCHEDULED,
        serviceType: '99213',
        serviceContextSource: 'MANUAL',
      }),
    );

    expect(result.reused).toBe(true);
    expect(result.visit.id).toBe(existing.id);
    expect(visits.query).not.toHaveBeenCalled();
  });

  it('creates a distinct Visit when department differs', async () => {
    const result = await service.create(
      'tenant-a',
      '00000000-0000-4000-8000-000000000003',
      Object.assign(new CreateVisitDto(), {
        emiratesId: '784-1990-0000000-0',
        coverageId: '00000000-0000-4000-8000-000000000002',
        facilityId: 'QA-FACILITY',
        department: 'Physiotherapy',
        visitType: VisitType.SCHEDULED,
        serviceType: '99213',
        serviceContextSource: 'MANUAL',
      }),
    );

    expect(visits.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ departmentKey: 'physiotherapy' }),
      }),
    );
    expect(result.reused).toBe(false);
    expect(visits.query).toHaveBeenCalledTimes(1);
  });

  it('rejects an oversized serviceType with a controlled 400 before persistence', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const payload = {
      emiratesId: '784-1990-0000000-0',
      coverageId: '00000000-0000-4000-8000-000000000002',
      facilityId: 'QA-FACILITY',
      department: 'General Medicine',
      visitType: VisitType.SCHEDULED,
      serviceType: `99213 - ${'S'.repeat(593)}`,
      serviceContextSource: 'MANUAL',
    };

    let caught: unknown;
    try {
      await pipe.transform(payload, { type: 'body', metatype: CreateVisitDto, data: '' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BadRequestException);
    expect((caught as BadRequestException).getStatus()).toBe(400);
    expect(visits.query).not.toHaveBeenCalled();
  });
});

import { EncounterType } from '@prisma/client';
import { EncountersService } from './encounters.service';
import { EncounterIdempotencyStore } from './services/idempotency.store';
import { StubFhirStructuralValidator } from './ports/fhir-structural.validator';
import { StubTerminologyValidator } from './ports/terminology.validator';
import { CreateEncounterDto } from './dto/encounter.dto';

describe('EncountersService (WP-24)', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const patientId = '22222222-2222-2222-2222-222222222222';
  const encounterId = '33333333-3333-3333-3333-333333333333';

  const detailRow = {
    id: encounterId,
    tenantId,
    patientId,
    visitId: null,
    coverageId: null,
    caseId: null,
    facilityId: 'DHA-F-1',
    clinicianId: 'DHA-P-1234567',
    encounterType: EncounterType.Outpatient,
    startAt: new Date('2026-08-01T08:00:00.000Z'),
    endAt: null,
    attestedAt: null,
    version: 1,
    createdAt: new Date('2026-08-01T08:00:00.000Z'),
    updatedAt: new Date('2026-08-01T08:00:00.000Z'),
    deletedAt: null,
    createdBy: 'tester',
    updatedBy: 'tester',
    diagnoses: [],
    serviceLines: [],
    supportingDocuments: [],
  };

  function setup(overrides?: {
    patient?: unknown;
    coverage?: unknown;
    createId?: string;
    findDetail?: unknown;
  }) {
    const tx = {
      encounter: {
        create: jest.fn().mockResolvedValue({ id: overrides?.createId ?? encounterId }),
        update: jest.fn().mockResolvedValue({}),
      },
      diagnosis: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      serviceLine: {
        create: jest.fn().mockResolvedValue({ id: 'line-1' }),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      activityObservation: {
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const prisma = {
      patient: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            Object.prototype.hasOwnProperty.call(overrides ?? {}, 'patient')
              ? overrides!.patient
              : { id: patientId },
          ),
      },
      coverage: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            Object.prototype.hasOwnProperty.call(overrides ?? {}, 'coverage')
              ? overrides!.coverage
              : null,
          ),
      },
      encounter: {
        findFirst: jest.fn().mockResolvedValue(overrides?.findDetail ?? detailRow),
        findMany: jest.fn().mockResolvedValue([overrides?.findDetail ?? detailRow]),
        count: jest.fn().mockResolvedValue(1),
        update: jest.fn().mockResolvedValue({}),
        create: tx.encounter.create,
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    const idempotency = new EncounterIdempotencyStore(redis as never);
    const service = new EncountersService(
      prisma as never,
      idempotency,
      new StubFhirStructuralValidator(),
      new StubTerminologyValidator(),
    );
    return { service, prisma, tx, idempotency };
  }

  const baseDto = (): CreateEncounterDto => ({
    patientId,
    class: 'OUTPATIENT',
    facilityId: 'DHA-F-1',
    clinician: 'DHA-P-1234567',
    period: { start: '2026-08-01T08:00:00.000Z' },
  });

  it('creates an encounter for an existing patient', async () => {
    const { service, prisma, tx } = setup();
    const result = await service.create(baseDto(), tenantId, 'tester');
    expect(prisma.patient.findFirst).toHaveBeenCalled();
    expect(tx.encounter.create).toHaveBeenCalled();
    expect(result.id).toBe(encounterId);
    expect(result.class).toBe('OUTPATIENT');
    expect(result.status).toBe('OPEN');
  });

  it('requires tenant header', async () => {
    const { service } = setup();
    await expect(service.create(baseDto(), undefined, 'tester')).rejects.toMatchObject({
      response: { error: { code: 'VALIDATION_FAILED' } },
    });
  });

  it('404 when patient missing', async () => {
    const { service } = setup({ patient: null });
    await expect(service.create(baseDto(), tenantId, 'tester')).rejects.toMatchObject({
      response: { error: { code: 'NOT_FOUND' } },
    });
  });

  it('404 when coverageId provided but missing', async () => {
    const { service } = setup({ coverage: null });
    await expect(
      service.create({ ...baseDto(), coverageId: '44444444-4444-4444-4444-444444444444' }, tenantId, 't'),
    ).rejects.toMatchObject({ response: { error: { code: 'NOT_FOUND' } } });
  });

  it('replays POST with same Idempotency-Key', async () => {
    const { service, idempotency, prisma } = setup();
    const key = 'idem-1';
    await idempotency.save(tenantId, key, idempotency.bodyHash(baseDto()), encounterId);
    prisma.encounter.findFirst.mockResolvedValue(detailRow);
    const result = await service.create(baseDto(), tenantId, 'tester', key);
    expect(result.id).toBe(encounterId);
  });

  it('conflicts when Idempotency-Key reused with different body', async () => {
    const { service, idempotency } = setup();
    const key = 'idem-2';
    await idempotency.save(tenantId, key, 'other-hash', encounterId);
    await expect(service.create(baseDto(), tenantId, 'tester', key)).rejects.toMatchObject({
      response: { error: { code: 'IDEMPOTENCY_KEY_CONFLICT' } },
    });
  });

  it('rejects diagnosis replace without If-Match', async () => {
    const { service } = setup();
    await expect(
      service.replaceDiagnoses(encounterId, { diagnoses: [] }, tenantId, 'tester'),
    ).rejects.toMatchObject({ response: { error: { code: 'VALIDATION_FAILED' } } });
  });

  it('rejects diagnosis replace when attested', async () => {
    const { service } = setup({
      findDetail: { ...detailRow, attestedAt: new Date(), version: 2 },
    });
    await expect(
      service.replaceDiagnoses(encounterId, { diagnoses: [] }, tenantId, 'tester', '2'),
    ).rejects.toMatchObject({ response: { error: { code: 'INVALID_STATE_TRANSITION' } } });
  });

  it('rejects stale If-Match', async () => {
    const { service } = setup();
    await expect(
      service.replaceDiagnoses(encounterId, { diagnoses: [] }, tenantId, 'tester', '99'),
    ).rejects.toMatchObject({ response: { error: { code: 'PRECONDITION_FAILED' } } });
  });

  it('atomically replaces diagnoses and bumps version', async () => {
    const { service, tx } = setup();
    await service.replaceDiagnoses(
      encounterId,
      {
        diagnoses: [{ type: 'PRINCIPAL', code: 'J02.9', description: 'Pharyngitis' }],
      },
      tenantId,
      'tester',
      '1',
    );
    expect(tx.diagnosis.deleteMany).toHaveBeenCalled();
    expect(tx.diagnosis.createMany).toHaveBeenCalled();
    expect(tx.encounter.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    );
  });

  it('lists with filters', async () => {
    const { service, prisma } = setup();
    const result = await service.list(tenantId, { class: 'OUTPATIENT', status: 'OPEN' });
    expect(prisma.encounter.findMany).toHaveBeenCalled();
    expect(result.data).toHaveLength(1);
    expect(result.total).toBe(1);
  });
});
