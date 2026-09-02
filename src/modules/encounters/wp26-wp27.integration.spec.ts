import { EncounterType } from '@prisma/client';
import { FhirR4ValidationService } from '../../fhir/services/fhir-r4-validation.service';
import { QuarantineService } from '../../fhir/services/quarantine.service';
import { TerminologyMappingService } from '../../fhir/services/terminology-mapping.service';
import { CanonicalTerminologyValidator } from './adapters/canonical-terminology.validator';
import { FhirR4StructuralValidator } from './adapters/fhir-r4-structural.validator';
import { EncountersService } from './encounters.service';
import { EncounterIdempotencyStore } from './services/idempotency.store';

describe('WP-26 -> WP-27 -> WP-24 ingestion order', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const patientId = '22222222-2222-4222-8222-222222222222';
  const visitId = '44444444-4444-4444-8444-444444444444';
  const encounterId = '33333333-3333-4333-8333-333333333333';

  function setup() {
    const quarantine = { record: jest.fn().mockResolvedValue({ id: 'q-1' }) };
    const structural = new FhirR4StructuralValidator(
      new FhirR4ValidationService(quarantine as unknown as QuarantineService),
    );
    const resolve = jest.fn(async (type: string, code: string) => {
      const normalized = code.trim().toUpperCase();
      const known =
        (type === 'FACILITY' && normalized === 'FAC-1') ||
        (type === 'CLINICIAN' && normalized === 'DHA-P-1234567') ||
        (type === 'ICD10CM' && normalized === 'I10') ||
        (type === 'CPT' && normalized === '99213');
      return known
        ? {
            mapped: true,
            type,
            originalCode: code,
            canonicalId: normalized,
            canonicalCode: normalized,
            display: normalized,
            source: 'test-registry',
          }
        : { mapped: false, type, originalCode: code, normalizedCode: normalized, reason: 'UNMAPPED' };
    });
    const terminology = new CanonicalTerminologyValidator({ resolve } as unknown as TerminologyMappingService);

    const detail = {
      id: encounterId,
      tenantId,
      patientId,
      visitId,
      coverageId: null,
      caseId: null,
      facilityId: 'FAC-1',
      clinicianId: 'DHA-P-1234567',
      encounterType: EncounterType.Outpatient,
      startAt: new Date('2026-08-01T08:00:00Z'),
      endAt: null,
      attestedAt: null,
      version: 1,
      createdAt: new Date('2026-08-01T08:00:00Z'),
      updatedAt: new Date('2026-08-01T08:00:00Z'),
      deletedAt: null,
      createdBy: 'tester',
      updatedBy: 'tester',
      diagnoses: [],
      serviceLines: [],
      supportingDocuments: [],
    };
    const tx = {
      encounter: { create: jest.fn().mockResolvedValue({ id: encounterId }) },
      diagnosis: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      serviceLine: { create: jest.fn().mockResolvedValue({ id: 'line-1' }) },
      activityObservation: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      patient: { findFirst: jest.fn().mockResolvedValue({ id: patientId }) },
      coverage: { findFirst: jest.fn().mockResolvedValue(null) },
      visit: {
        findFirst: jest.fn().mockResolvedValue({
          id: visitId,
          tenantId,
          patientId,
          eligibilityState: 'Eligible',
          deletedAt: null,
        }),
      },
      encounter: { findFirst: jest.fn().mockResolvedValue(detail) },
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    const service = new EncountersService(
      prisma as never,
      new EncounterIdempotencyStore(redis as never),
      structural,
      terminology,
    );
    return { service, quarantine, resolve, tx };
  }

  const validDto = () => ({
    patientId,
    visitId,
    class: 'OUTPATIENT' as const,
    facilityId: 'FAC-1',
    clinician: 'DHA-P-1234567',
    period: { start: '2026-08-01T08:00:00Z' },
    diagnoses: [{ type: 'PRINCIPAL' as const, code: 'I10' }],
    serviceLines: [
      { code: '99213', codeSystem: 'CPT' as const, net: 150, clinicianLicenceId: 'DHA-P-1234567' },
    ],
  });

  it('quarantines structural failure and performs no terminology lookup or persistence', async () => {
    const { service, quarantine, resolve, tx } = setup();
    await expect(
      service.create({ ...validDto(), period: [] as never }, tenantId, 'tester'),
    ).rejects.toMatchObject({
      response: { error: { code: 'VALIDATION_FAILED', category: 'FHIR_STRUCTURE_INVALID' } },
    });
    expect(quarantine.record).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
    expect(tx.encounter.create).not.toHaveBeenCalled();
  });

  it('allows structural pass, flags unmapped terminology, and does not persist', async () => {
    const { service, quarantine, tx } = setup();
    const dto = validDto();
    dto.diagnoses[0].code = 'FAKE-ICD';
    await expect(service.create(dto, tenantId, 'tester')).rejects.toMatchObject({
      response: { error: { code: 'TERMINOLOGY_UNMAPPED' } },
    });
    expect(quarantine.record).not.toHaveBeenCalled();
    expect(tx.encounter.create).not.toHaveBeenCalled();
  });

  it('persists only after structural and terminology gates both pass', async () => {
    const { service, quarantine, resolve, tx } = setup();
    await expect(service.create(validDto(), tenantId, 'tester')).resolves.toMatchObject({
      id: encounterId,
    });
    expect(quarantine.record).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledWith('ICD10CM', 'I10', { tenantId: undefined });
    expect(tx.encounter.create).toHaveBeenCalledTimes(1);
    expect(tx.diagnosis.createMany).toHaveBeenCalledTimes(1);
    expect(tx.serviceLine.create).toHaveBeenCalledTimes(1);
  });
});
