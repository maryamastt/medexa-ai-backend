import { DiagnosisType } from '@prisma/client';
import { caseToFhirClaim } from '../mappers/claim.mapper';
import { patientToFhir, fhirToPatientFields, type PatientRow } from './patient.mapper';
import { coverageToFhir, fhirToCoverageFields } from './coverage.mapper';
import { encounterToFhir } from './encounter.mapper';
import { conditionToFhir, fhirToDiagnosisFields } from './condition.mapper';
import { procedureToFhir } from './procedure.mapper';
import { auditEventToFhir } from './audit-event.mapper';
import { provenanceToFhir } from './provenance.mapper';
import { validateResource, validateOrRaise } from '../validators/fhir-validator';
import { MRN, EMIRATES_ID, MEMBER_ID } from '../constants/identifier-systems';
import { runWithTenant, getCurrentTenantId } from '../../common/tenancy/tenant-context';

describe('Group D FHIR (WP-32/33/35/37/39/40/41)', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';

  describe('Patient WP-32', () => {
    const patient = {
      id: 'pat-1',
      tenantId,
      mrn: 'MRN-1',
      emiratesId: '784-1990-1234567-1',
      fullName: 'Aisha Al Mansoori',
      emiratesIdEnc: Buffer.from('enc'),
      emiratesIdHash: 'hash-pat-1',
      fullNameEnc: Buffer.from('name'),
      source: 'SCRIBE',
      createdBy: '',
      updatedBy: '',
      fhirPatientId: null,
      contactPhoneEnc: null,
      contact_phone: null,
      passportNumberEnc: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      deletedAt: null,
      gender: 'Female',
      dateOfBirth: '1990-05-01',
      contactEmail: 'aisha@example.com',
      city: 'Dubai',
      nationality: 'AE',
    } as PatientRow;

    it('maps DB → FHIR with identifiers and contact', () => {
      const fhir = patientToFhir(patient);
      expect(fhir.resourceType).toBe('Patient');
      expect(validateResource(fhir, 'Patient').valid).toBe(true);
      const systems = ((fhir.identifier as Array<{ system: string }>) ?? []).map(
        (i) => i.system,
      );
      expect(systems).toContain(MRN);
      expect(systems).toContain(EMIRATES_ID);
    });

    it('round-trips Patient fields', () => {
      const fhir = patientToFhir(patient);
      const back = fhirToPatientFields(fhir, tenantId);
      expect(back.mrn).toBe('MRN-1');
      expect(back.emiratesId).toBe('784-1990-1234567-1');
      expect(back.fullName).toBe('Aisha Al Mansoori');
      expect(back.city).toBe('Dubai');
      expect(back.nationality).toBe('AE');
      expect(back.gender).toBe('Female');
    });
  });

  describe('Coverage WP-33', () => {
    it('maps payer/member and validates', () => {
      const fhir = coverageToFhir(
        {
          id: 'cov-1',
          tenantId,
          payerId: 'pay-1',
          tpaId: null,
          memberId: 'MEM-99',
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
          payer: { payerCode: 'INS-1', name: 'Insurer' },
          tpa: null,
          planName: 'Gold',
          effectiveFrom: '2026-01-01',
          effectiveTo: '2026-12-31',
        },
        'pat-1',
      );
      expect(fhir.resourceType).toBe('Coverage');
      expect(validateResource(fhir, 'Coverage').valid).toBe(true);
      const back = fhirToCoverageFields(fhir, tenantId);
      expect(back.memberId).toBe('MEM-99');
      expect(back.planName).toBe('Gold');
    });
  });

  describe('Claim WP-35', () => {
    const caseRow = {
      id: 'case-1',
      caseRef: 'CASE-1',
      tenantId,
      createdAt: new Date('2026-01-01'),
      payer: { payerCode: 'P1', name: 'Payer' },
      patient: { id: 'pat-1' },
      encounter: {
        id: 'enc-1',
        startAt: new Date('2026-01-02'),
        endAt: null as Date | null,
      },
      coverage: { id: 'cov-1', memberId: 'M1' },
      diagnoses: [
        {
          id: 'dx-1',
          ordinal: 1,
          type: DiagnosisType.Principal,
          code: 'J02.9',
          description: 'Pharyngitis',
        },
      ],
      serviceLines: [
        {
          id: 'sl-1',
          code: '99213',
          description: 'Office visit',
          quantity: { toString: () => '1' },
          netAed: { toString: () => '150' },
          codeSystem: 'CPT',
          observations: [
            { obsType: 'LOINC', code: '8480-6', value: '120' },
          ],
        },
      ],
    };

    it('builds WP-41 valid claim with procedures and supportingInfo', () => {
      const claim = caseToFhirClaim(caseRow);
      expect(claim.resourceType).toBe('Claim');
      expect(claim.use).toBe('claim');
      expect((claim.procedure as unknown[]).length).toBe(1);
      expect((claim.supportingInfo as unknown[]).length).toBe(1);
      expect(validateResource(claim, 'Claim').errors).toEqual([]);
      validateOrRaise(claim, 'Claim');
    });

    it('supports use=preauthorization on same Claim type', () => {
      const claim = caseToFhirClaim(caseRow, { use: 'preauthorization' });
      expect(claim.use).toBe('preauthorization');
      expect(validateResource(claim, 'Claim').valid).toBe(true);
    });

    it('rejects claim without diagnosis (claim-2)', () => {
      const claim = caseToFhirClaim({ ...caseRow, diagnoses: [] });
      expect(validateResource(claim, 'Claim').errors.some((e) => e.code === 'claim-2')).toBe(
        true,
      );
    });
  });

  describe('Encounter/Condition/Procedure WP-37', () => {
    it('maps encounter class AMB for outpatient', () => {
      const fhir = encounterToFhir({
        id: 'enc-1',
        tenantId,
        patientId: 'pat-1',
        visitId: null,
        coverageId: null,
        caseId: null,
        facilityId: 'F1',
        clinicianId: 'C1',
        encounterType: 'Outpatient' as never,
        startAt: new Date('2026-01-01'),
        endAt: null,
        attestedAt: null,
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
        patient: { id: 'pat-1' },
      });
      expect((fhir.class as { code: string }).code).toBe('AMB');
      expect(validateResource(fhir, 'Encounter').valid).toBe(true);
    });

    it('round-trips diagnosis Condition code', () => {
      const fhir = conditionToFhir(
        {
          id: 'dx-1',
          tenantId,
          encounterId: 'enc-1',
          caseId: 'case-1',
          code: 'J02.9',
          description: 'Pharyngitis',
          type: DiagnosisType.Principal,
          isPrimary: true,
          ordinal: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
          createdBy: '',
          updatedBy: '',
          case: { caseRef: 'CASE-1', patientId: 'pat-1', patient: { id: 'pat-1' } },
        },
        'pat-1',
      );
      expect(validateResource(fhir, 'Condition').valid).toBe(true);
      const back = fhirToDiagnosisFields(fhir, tenantId);
      expect(back.code).toBe('J02.9');
      expect(back.isPrimary).toBe(true);
    });

    it('maps procedure from service line', () => {
      const fhir = procedureToFhir(
        {
          id: 'sl-1',
          tenantId,
          encounterId: 'enc-1',
          caseId: 'case-1',
          activityId: 'a1',
          code: '99213',
          codeSystem: 'CPT' as never,
          description: 'Visit',
          quantity: { toString: () => '1' } as never,
          netAed: { toString: () => '100' } as never,
          clinicianId: 'C1',
          authRequired: false,
          docReady: true,
          priorAuthorizationId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
          createdBy: '',
          updatedBy: '',
        },
        'pat-1',
      );
      expect(validateResource(fhir, 'Procedure').valid).toBe(true);
    });
  });

  describe('AuditEvent / Provenance WP-39/40', () => {
    it('maps hash-chained audit event', () => {
      const fhir = auditEventToFhir({
        id: 'ae-1',
        tenantId,
        caseId: 'case-1',
        action: 'CLAIM_ASSEMBLED',
        actor: 'system',
        detail: 'ok',
        sequence: BigInt(2),
        contentHash: 'abc',
        prevHash: 'def',
        createdAt: new Date('2026-01-01'),
        case: { caseRef: 'CASE-1' },
      });
      expect(fhir.resourceType).toBe('AuditEvent');
      expect(validateResource(fhir, 'AuditEvent').valid).toBe(true);
    });

    it('maps provenance with rule_ids and model invocation', () => {
      const fhir = provenanceToFhir({
        id: 'prov-1',
        tenantId,
        resourceType: 'Claim',
        resourceId: 'case-1',
        source: 'claim-assembly',
        agent: 'system',
        modelInvocationId: 'mi-1',
        ruleIds: ['BRVR-001'],
        createdAt: new Date('2026-01-01'),
      });
      expect(fhir.resourceType).toBe('Provenance');
      expect(validateResource(fhir, 'Provenance').valid).toBe(true);
    });
  });

  describe('tenant context', () => {
    it('exposes app.currentTenant via ALS', () => {
      runWithTenant(tenantId, () => {
        expect(getCurrentTenantId()).toBe(tenantId);
      });
      expect(getCurrentTenantId()).toBeNull();
    });
  });

  it('MEMBER_ID constant is stable', () => {
    expect(MEMBER_ID).toContain('member-id');
  });
});
