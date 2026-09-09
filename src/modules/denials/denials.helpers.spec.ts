import {
  categoryForCode,
  denialFePayload,
  formatAppealDisplayId,
  patientNameFromCase,
  resolveResubmissionType,
} from './denials.helpers';
import { DenialFamily } from './denials.enums';

describe('denials.helpers', () => {
  describe('categoryForCode', () => {
    it('maps AUTH prefix to AUTH', () => {
      expect(categoryForCode('AUTH-001')).toBe(DenialFamily.AUTH);
    });

    it('maps MNEC prefix to MNEC', () => {
      expect(categoryForCode('MNEC-12')).toBe(DenialFamily.MNEC);
    });

    it('maps PRCE/BENX to BENX', () => {
      expect(categoryForCode('PRCE-002')).toBe(DenialFamily.BENX);
      expect(categoryForCode('BENX-9')).toBe(DenialFamily.BENX);
    });

    it('defaults to CODE', () => {
      expect(categoryForCode('XYZ-1')).toBe(DenialFamily.CODE);
      expect(categoryForCode(null)).toBe(DenialFamily.CODE);
    });
  });

  describe('formatAppealDisplayId', () => {
    it('uses claim numeric suffix', () => {
      expect(formatAppealDisplayId({ id: 'abc', claimId: 'CLM-1003' })).toBe(
        'APL-1003',
      );
    });

    it('bumps small numbers into 1000+', () => {
      expect(formatAppealDisplayId({ id: 'x', claimId: 'DEMO-03' })).toBe(
        'APL-1003',
      );
    });

    it('falls back to APL-1001', () => {
      expect(formatAppealDisplayId('')).toBe('APL-1001');
    });
  });

  describe('patientNameFromCase', () => {
    it('returns mrn when present', () => {
      expect(patientNameFromCase({ patient: { mrn: 'MRN-9' } })).toBe('MRN-9');
    });

    it('returns empty when missing', () => {
      expect(patientNameFromCase(null)).toBe('');
      expect(patientNameFromCase({ patient: null })).toBe('');
    });
  });

  describe('denialFePayload', () => {
    it('builds FE shape with display id and appeal id', () => {
      const payload = denialFePayload({
        id: '11111111-1111-1111-1111-111111111111',
        claimId: 'CLM-1014',
        amountAed: '250.50',
        status: 'PENDING',
        rootCause: 'CODE',
        denialCodeId: 'PRCE-002',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        payer: { name: 'Daman' },
        case: { patient: { mrn: 'P1' } },
        appeals: [{ id: '22222222-2222-2222-2222-222222222222' }],
      });

      expect(payload.id).toBe('APL-1014');
      expect(payload.denial_number).toBe('APL-1014');
      expect(payload.appeal_id).toBe('22222222-2222-2222-2222-222222222222');
      expect(payload.patientName).toBe('P1');
      expect(payload.payer).toBe('Daman');
      expect(payload.amountAed).toBe(250.5);
      expect(payload.denialCode).toBe('PRCE-002');
      expect(payload.status).toBe('PENDING');
    });
  });

  describe('resolveResubmissionType', () => {
    it('returns Correction for CODING and DOCUMENTATION root causes', () => {
      expect(resolveResubmissionType('CODING', 'CODE-004')).toBe('Correction');
      expect(resolveResubmissionType('DOCUMENTATION', 'DOC-006')).toBe('Correction');
      expect(resolveResubmissionType('CODE', 'GEN-01')).toBe('Correction');
      expect(resolveResubmissionType(null, 'DRG-005')).toBe('Correction');
    });

    it('returns InternalComplaint for clinical disputes and authorization denials', () => {
      expect(resolveResubmissionType('MEDICAL_NECESSITY', 'MNEC-002')).toBe('InternalComplaint');
      expect(resolveResubmissionType('AUTHORIZATION', 'AUTH-001')).toBe('InternalComplaint');
      expect(resolveResubmissionType('BENEFIT_LIMIT', 'BENX-003')).toBe('InternalComplaint');
      expect(resolveResubmissionType('FWA', 'AUTH-001')).toBe('InternalComplaint');
      expect(resolveResubmissionType(null, 'MNEC-005')).toBe('InternalComplaint');
    });
  });
});

