import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PatientsService } from './patients.service';
import {
  decryptField,
  encryptField,
  generateCoherentEmiratesId,
  maskEmiratesId,
  normalizeEmiratesId,
  validateEmiratesId,
} from './utils/emirates-id.util';

describe('WP-22: Patient Data Ingestion Connector', () => {
  let service: PatientsService;

  beforeEach(() => {
    service = new PatientsService();
  });

  describe('PHI field encryption', () => {
    it('round-trips AES envelope encryption', () => {
      const plain = 'Amina Al Mansoori';
      expect(decryptField(encryptField(plain))).toBe(plain);
    });

    it('decodes rcm_production_mock_data fixture bytea (UTF-8 base64 of enc: prefix)', () => {
      const fixture = Buffer.from('ZW5jOkZhdGltYSBBbCBNYW5zb3VyaQ==', 'utf8');
      expect(decryptField(fixture)).toBe('Fatima Al Mansouri');
    });

    it('decodes corrupted TEST-PAT fixture suffix (truncated base64 in mock JSON)', () => {
      const fixture = Buffer.from('ZW5jOlRFU1QtUEFU-019', 'utf8');
      expect(decryptField(fixture)).toBe('TEST-PAT-019');
    });
  });

  describe('Emirates ID Normalization & Validation (§4.5 / LLD §7.2)', () => {
    it('normalizes compact and spaced 15-digit Emirates IDs into 784-YYYY-XXXXXXX-Z format', () => {
      expect(normalizeEmiratesId('784199012345671')).toBe('784-1990-1234567-1');
      expect(normalizeEmiratesId('784 1990 1234567 1')).toBe('784-1990-1234567-1');
      expect(normalizeEmiratesId('784-1990-1234567-1')).toBe('784-1990-1234567-1');
    });

    it('validates 784-format Emirates ID and rejects malformed IDs', () => {
      expect(validateEmiratesId('784-1990-1234567-1')).toBe(true);
      expect(validateEmiratesId('784199012345671')).toBe(true);
      expect(validateEmiratesId('999-1990-1234567-1')).toBe(false); // Must start with 784
      expect(validateEmiratesId('784-1800-1234567-1')).toBe(false); // Year < 1900
      expect(validateEmiratesId('784-2099-1234567-1')).toBe(false); // Future year
      expect(validateEmiratesId('invalid-string')).toBe(false);
    });

    it('masks Emirates ID conforming to LLD §4.5 (784-****-***NNNN-C)', () => {
      expect(maskEmiratesId('784-1990-1234567-1')).toBe('784-****-***4567-1');
    });

    it('deterministically generates coherent 784 Emirates ID for scribe-originated encounters', () => {
      const eid1 = generateCoherentEmiratesId('MRN-882100');
      const eid2 = generateCoherentEmiratesId('MRN-882100');
      expect(eid1).toBe(eid2);
      expect(validateEmiratesId(eid1)).toBe(true);
    });
  });

  describe('Patient Ingestion Pipeline (WP-22)', () => {
    it('ingests a valid patient record and returns 201 response with masked PHI and blind hash', async () => {
      const result = await service.ingestPatient(
        {
          emiratesId: '784-1990-1234567-1',
          name: { text: 'Amina Al Mansoori' },
          birthDate: '1990-01-15',
          gender: 'FEMALE',
          mrn: 'MRN-1001',
          city: 'Dubai',
        },
        'tenant-alpha',
        'frontdesk-user',
      );

      expect(result.id).toBeDefined();
      expect(result.tenantId).toBe('tenant-alpha');
      expect(result.fullName).toBe('Amina Al Mansoori');
      expect(result.emiratesIdMasked).toBe('784-****-***4567-1');
      expect(result.emiratesIdHash).toBeDefined();
      expect(result.mrn).toBe('MRN-1001');
      expect(result.emiratesId).toBe('784-1990-1234567-1');
      expect(result.source).toBe('HIS_INGEST');

      const fetched = await service.getPatientById(result.id, 'tenant-alpha');
      expect(fetched.id).toBe(result.id);
      expect(fetched.tenantId).toBe('tenant-alpha');
      expect(fetched.mrn).toBe('MRN-1001');
    });

    it('generates a coherent 784 Emirates ID and MRN for scribe-originated ingest without an EID', async () => {
      const result = await service.ingestPatient(
        {
          fullName: 'Scribe Encounter Patient',
          source: 'SCRIBE',
          mrn: 'MRN-882100',
        },
        'tenant-alpha',
      );

      expect(result.source).toBe('SCRIBE');
      expect(result.mrn).toBe('MRN-882100');
      expect(validateEmiratesId(result.emiratesId)).toBe(true);
      expect(result.emiratesId).toBe(generateCoherentEmiratesId('MRN-882100'));
    });

    it('prevents duplicate Emirates ID within the same tenant (409 Conflict)', async () => {
      await service.ingestPatient(
        {
          emiratesId: '784-1990-1234567-1',
          fullName: 'Amina Al Mansoori',
        },
        'tenant-alpha',
      );

      await expect(
        service.ingestPatient(
          {
            emiratesId: '784-1990-1234567-1',
            fullName: 'Amina Duplicate',
          },
          'tenant-alpha',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('allows identical Emirates ID in different tenants without cross-tenant leakage', async () => {
      const p1 = await service.ingestPatient(
        {
          emiratesId: '784-1990-1234567-1',
          fullName: 'Amina Tenant 1',
        },
        'tenant-alpha',
      );

      const p2 = await service.ingestPatient(
        {
          emiratesId: '784-1990-1234567-1',
          fullName: 'Amina Tenant 2',
        },
        'tenant-beta',
      );

      expect(p1.id).not.toBe(p2.id);
      expect(p1.tenantId).toBe('tenant-alpha');
      expect(p2.tenantId).toBe('tenant-beta');
    });

    it('rejects invalid Emirates ID format with 422 Unprocessable Entity', async () => {
      await expect(
        service.ingestPatient(
          {
            emiratesId: 'not-an-emirates-id',
            fullName: 'Bad ID Patient',
          },
          'tenant-alpha',
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects future birth date with 422 Unprocessable Entity', async () => {
      await expect(
        service.ingestPatient(
          {
            emiratesId: '784-1990-1234567-1',
            fullName: 'Future Born Patient',
            birthDate: '2099-01-01',
          },
          'tenant-alpha',
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('performs blind hash lookup by Emirates ID without full table decryption', async () => {
      const created = await service.ingestPatient(
        {
          emiratesId: '784-1992-7654321-2',
          fullName: 'Tariq Al Hashimi',
        },
        'tenant-alpha',
      );

      const found = await service.lookupPatient(
        {
          value: '784-1992-7654321-2',
        },
        'tenant-alpha',
      );

      expect(found.id).toBe(created.id);
      expect(found.fullName).toBe('Tariq Al Hashimi');
    });

    it('supports audited re-identification when purpose is provided', async () => {
      const created = await service.ingestPatient(
        {
          emiratesId: '784-1995-1122334-5',
          fullName: 'Fatima Al Nuaimi',
          contactPhone: '+971509988776',
        },
        'tenant-alpha',
      );

      const reidentified = await service.reidentifyPatient(
        created.id,
        { purpose: 'Clinical emergency triage' },
        'tenant-alpha',
      );

      expect(reidentified.clearEmiratesId).toBe('784-1995-1122334-5');
      expect(reidentified.clearFullName).toBe('Fatima Al Nuaimi');
      expect(reidentified.clearContactPhone).toBe('+971509988776');
    });
  });
});
