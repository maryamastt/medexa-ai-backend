import { HttpException } from '@nestjs/common';
import { FhirR4ValidationService } from '../services/fhir-r4-validation.service';
import { QuarantineService } from '../services/quarantine.service';
import { validateResource } from './fhir-validator';
import * as codesys from '../constants/code-systems';
import * as idsys from '../constants/identifier-systems';

const ref = (type: string, id = '1') => ({
  reference: `${type}/${id}`,
  identifier: { system: `${idsys.MEDEXA_NAMESPACE}/identifier/${type.toLowerCase()}-id`, value: id },
});
const coding = (system: string, code: string) => ({ coding: [{ system, code }] });

const validResources: Record<string, Record<string, unknown>> = {
  Patient: {
    resourceType: 'Patient',
    identifier: [{ system: idsys.MRN, value: 'MRN-1' }],
    name: [{ text: 'Valid Patient' }],
    birthDate: '1990-01-01',
  },
  Coverage: {
    resourceType: 'Coverage',
    identifier: [{ system: idsys.MEMBER_ID, value: 'MEM-1' }],
    status: 'active',
    beneficiary: ref('Patient'),
    payor: [{ identifier: { system: codesys.PAYER, value: 'PAY-1' } }],
    period: { start: '2026-01-01', end: '2026-12-31' },
  },
  Encounter: {
    resourceType: 'Encounter',
    status: 'in-progress',
    class: { system: codesys.ENCOUNTER_CLASS, code: 'AMB' },
    subject: ref('Patient'),
    period: { start: '2026-08-01T08:00:00Z' },
    participant: [{ individual: ref('Practitioner') }],
    serviceProvider: ref('Organization'),
  },
  Condition: {
    resourceType: 'Condition',
    category: [coding(codesys.CONDITION_CATEGORY, 'encounter-diagnosis')],
    code: coding(codesys.ICD10_CM, 'I10'),
    subject: ref('Patient'),
  },
  Procedure: {
    resourceType: 'Procedure',
    status: 'completed',
    code: coding(codesys.CPT, '99213'),
    subject: ref('Patient'),
    encounter: ref('Encounter'),
  },
  Claim: {
    resourceType: 'Claim',
    status: 'active',
    type: coding(codesys.CLAIM_TYPE, 'professional'),
    use: 'claim',
    patient: ref('Patient'),
    created: '2026-08-01T08:00:00Z',
    insurer: { identifier: { system: codesys.PAYER, value: 'PAY-1' } },
    diagnosis: [{ sequence: 1, diagnosisReference: ref('Condition') }],
    insurance: [{ sequence: 1, focal: true, coverage: ref('Coverage') }],
    item: [{ sequence: 1, productOrService: coding(codesys.CPT, '99213') }],
  },
};

describe('WP-26 FHIR R4 structural profiles', () => {
  it.each(Object.entries(validResources))('accepts valid %s', (resourceType, resource) => {
    expect(validateResource(resource, resourceType)).toEqual({
      resourceType,
      valid: true,
      errors: [],
    });
  });

  it('rejects a required singleton that is missing with a precise path', () => {
    const resource = { ...validResources.Encounter };
    delete resource.subject;
    expect(validateResource(resource, 'Encounter').errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'subject', code: 'structure-required' })]),
    );
  });

  it('rejects repeated singleton cardinality', () => {
    const resource = { ...validResources.Encounter, period: [{ start: '2026-01-01' }] };
    expect(validateResource(resource, 'Encounter').errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'period', code: 'structure-cardinality' })]),
    );
  });

  it('rejects empty required arrays and malformed nested children', () => {
    const resource = { ...validResources.Claim, diagnosis: [], insurance: [{ sequence: 1, focal: true }] };
    const paths = validateResource(resource, 'Claim').errors.map((entry) => entry.path);
    expect(paths).toEqual(expect.arrayContaining(['diagnosis', 'insurance[0].coverage']));
  });

  it('rejects invalid primitive shape', () => {
    const resource = { ...validResources.Patient, birthDate: '01/01/1990' };
    expect(validateResource(resource, 'Patient').errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'birthDate', code: 'structure-primitive' })]),
    );
  });

  it('does not perform terminology validity in WP-26', () => {
    const resource = {
      ...validResources.Condition,
      code: coding(codesys.ICD10_CM, 'FAKE-NOT-IN-DICTIONARY'),
    };
    expect(validateResource(resource, 'Condition').valid).toBe(true);
  });

  it('quarantines before returning the typed validation envelope', async () => {
    const quarantine = { record: jest.fn().mockResolvedValue({ id: 'q-1' }) };
    const service = new FhirR4ValidationService(quarantine as unknown as QuarantineService);
    const resource = { ...validResources.Patient, name: [] };

    let error: unknown;
    try {
      await service.validateInboundOrThrow(
        [{ resourceType: 'Patient', resource }],
        { tenantId: 'tenant-1', source: 'test', rawPayload: resource },
      );
    } catch (caught) {
      error = caught;
    }

    expect(quarantine.record).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getResponse()).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        category: 'FHIR_STRUCTURE_INVALID',
        details: expect.arrayContaining([expect.objectContaining({ path: 'name' })]),
      },
    });
  });

  it('stores encrypted quarantine payload metadata rather than plaintext PHI', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'q-1' });
    const service = new QuarantineService({ quarantinedResource: { create } } as never);
    await service.record(
      {
        tenantId: 'tenant-1',
        resourceType: 'Patient',
        source: 'test',
        payload: { name: 'Sensitive Patient Name' },
      },
      [{ path: 'name', code: 'structure-required', message: 'required' }],
    );
    const stored = create.mock.calls[0][0].data.payload;
    expect(JSON.stringify(stored)).not.toContain('Sensitive Patient Name');
    expect(stored).toMatchObject({ algorithm: 'AES-256-GCM', sha256: expect.any(String) });
  });
});
