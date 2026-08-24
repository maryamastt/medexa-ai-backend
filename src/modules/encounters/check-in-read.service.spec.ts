import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Repository } from 'typeorm';
import { CheckInReadService } from './check-in-read.service';
import { CoverageListQueryDto } from './dto/check-in-read.dto';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Payer } from './entities/payer.entity';

describe('Check-In PostgreSQL read contracts', () => {
  const patients = { findOne: jest.fn() };
  const facilities = { find: jest.fn() };
  const coverages = { find: jest.fn() };
  const service = new CheckInReadService(
    patients as unknown as Repository<Patient>,
    facilities as unknown as Repository<Facility>,
    coverages as unknown as Repository<Coverage>,
  );

  beforeEach(() => jest.clearAllMocks());

  it('returns only the frontend patient fields from a tenant-scoped Emirates ID lookup', async () => {
    const patient = Object.assign(new Patient(), {
      id: '00000000-0000-4000-8000-000000000001',
      tenantId: 'tenant-a',
      dateOfBirth: '1990-01-01',
      gender: 'Male',
    });
    patient.fullName = 'Synthetic Eligibility Patient';
    patients.findOne.mockResolvedValue(patient);

    await expect(service.lookupPatientByEmiratesId('tenant-a', '784-1990-0000000-0')).resolves.toEqual({
      id: patient.id,
      name: { text: 'Synthetic Eligibility Patient' },
      birthDate: '1990-01-01',
      gender: 'Male',
    });
    expect(patients.findOne).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', emiratesIdHash: expect.any(String) },
    });
  });

  it('returns PATIENT_NOT_FOUND for absent and cross-tenant patient lookups', async () => {
    patients.findOne.mockResolvedValue(null);
    await expect(service.lookupPatientByEmiratesId('tenant-b', '784-1990-0000000-0'))
      .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
  });

  it('applies tenant and active filters and maps only safe Facility fields', async () => {
    facilities.find.mockResolvedValue([
      Object.assign(new Facility(), { id: 'facility-row', code: 'QA-FACILITY', name: 'Medexa QA Facility' }),
    ]);
    await expect(service.listFacilities('tenant-a', true)).resolves.toEqual([
      { id: 'QA-FACILITY', name: 'Medexa QA Facility' },
    ]);
    expect(facilities.find).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', active: true },
      order: { name: 'ASC', code: 'ASC', id: 'ASC' },
    });
  });

  it('maps tenant-scoped Coverage, payer, masked member, plan, status, and period fields', async () => {
    patients.findOne.mockResolvedValue(Object.assign(new Patient(), { id: 'patient-a' }));
    const payer = Object.assign(new Payer(), { payerCode: 'MOCK-QA', name: 'Mock QA Payer' });
    const coverage = Object.assign(new Coverage(), {
      id: 'coverage-a', payer, status: 'ACTIVE', planName: 'QA Plan',
      effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31',
    });
    coverage.memberId = 'QA-MEMBER-1234';
    coverages.find.mockResolvedValue([coverage]);

    await expect(service.listCoverages('tenant-a', 'patient-a')).resolves.toEqual({
      data: [{
        rowId: 'coverage-a', payer: { code: 'MOCK-QA', name: 'Mock QA Payer' },
        member: { masked: '**********1234' }, status: 'ACTIVE', planName: 'QA Plan',
        period: { start: '2026-01-01', end: '2026-12-31' },
      }],
    });
    expect(coverages.find).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 'tenant-a', patientId: 'patient-a' },
      relations: { payer: true },
    }));
  });

  it('does not query Coverage when the patient is outside the current tenant', async () => {
    patients.findOne.mockResolvedValue(null);
    await expect(service.listCoverages('tenant-b', '00000000-0000-4000-8000-000000000001'))
      .rejects.toMatchObject({ code: 'PATIENT_NOT_FOUND', status: 404 });
    expect(coverages.find).not.toHaveBeenCalled();
  });

  it('rejects missing and invalid Coverage patientId query values', async () => {
    const missing = await validate(plainToInstance(CoverageListQueryDto, {}));
    const invalid = await validate(plainToInstance(CoverageListQueryDto, { patientId: 'not-a-uuid' }));
    expect(missing.some((error) => error.property === 'patientId')).toBe(true);
    expect(invalid.some((error) => error.property === 'patientId')).toBe(true);
  });
});
