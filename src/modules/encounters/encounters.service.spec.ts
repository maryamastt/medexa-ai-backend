import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Repository } from 'typeorm';
import { VisitType } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { EncountersService } from './encounters.service';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Visit } from './entities/visit.entity';

describe('Visit creation contract', () => {
  const visits = {
    create: jest.fn((value: Partial<Visit>) => Object.assign(new Visit(), value, {
      id: '00000000-0000-4000-8000-000000000004',
    })),
    save: jest.fn(async (value: Visit) => value),
  };
  const patients = { findOne: jest.fn() };
  const coverages = { findOne: jest.fn() };
  const facilities = { findOne: jest.fn() };
  const service = new EncountersService(
    visits as unknown as Repository<Visit>,
    patients as unknown as Repository<Patient>,
    coverages as unknown as Repository<Coverage>,
    facilities as unknown as Repository<Facility>,
  );

  beforeEach(() => {
    jest.clearAllMocks();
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

    expect(result.visit.requestedCptCode).toBe('99213');
    expect(result.visit.serviceDescription).toBe(description);
    expect(result.visit.serviceDescription).toHaveLength(586);
    expect(visits.save).toHaveBeenCalledTimes(1);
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
    expect(visits.save).not.toHaveBeenCalled();
  });
});
