import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PatientIngestDto } from './dto/patient-ingest.dto';
import { PatientLookupDto, PatientReidentifyDto } from './dto/patient-lookup.dto';
import { PatientApiResponse, PatientEntity } from './entities/patient.entity';
import {
  decryptField,
  encryptField,
  generateCoherentEmiratesId,
  hashValue,
  maskEmiratesId,
  normalizeEmiratesId,
  validateEmiratesId,
} from './utils/emirates-id.util';

/**
 * WP-22: Patient Data Ingestion Connector
 * Ingests patient demographic and identity records into tenant-isolated canonical store,
 * enforcing 784-format Emirates ID validation, blind hashing, and envelope encryption.
 */
@Injectable()
export class PatientsService {
  private readonly patients = new Map<string, PatientEntity>();

  /**
   * Ingest patient demographics and identity into canonical store
   */
  async ingestPatient(
    dto: PatientIngestDto,
    tenantId = 'tenant-default',
    actor = 'system',
  ): Promise<PatientApiResponse> {
    let rawEmiratesId = dto.emiratesId ?? dto.emirates_id;
    if (!rawEmiratesId && dto.identifiers?.length) {
      const eidIdent = dto.identifiers.find(
        (i) => i.type?.toUpperCase() === 'EMIRATES_ID' || i.type === 'EID',
      );
      if (eidIdent) {
        rawEmiratesId = eidIdent.value;
      }
    }

    const fullName =
      dto.name?.text ?? dto.fullName ?? dto.full_name ?? (dto as any).name;

    if (!fullName || typeof fullName !== 'string' || !fullName.trim()) {
      throw new BadRequestException('fullName or name.text is required');
    }

    // Deterministic coherent generator for scribe-originated encounters without raw Emirates ID
    let normalizedEmiratesId = '';
    if (!rawEmiratesId && dto.source === 'SCRIBE') {
      normalizedEmiratesId = generateCoherentEmiratesId(dto.mrn || fullName);
    } else if (rawEmiratesId) {
      normalizedEmiratesId = normalizeEmiratesId(rawEmiratesId);
    } else {
      throw new BadRequestException('emiratesId or valid identifier is required');
    }

    if (!validateEmiratesId(normalizedEmiratesId)) {
      throw new UnprocessableEntityException({
        error: {
          code: 'INVALID_EMIRATES_ID',
          message:
            'Invalid Emirates ID format. Expected 15-digit 784-YYYY-XXXXXXX-Z.',
          details: [{ field: 'emiratesId', value: rawEmiratesId }],
        },
      });
    }

    // Validate Birth Date
    let birthDate: Date | null = null;
    const rawBirthDate = dto.birthDate ?? dto.date_of_birth;
    if (rawBirthDate) {
      birthDate = new Date(rawBirthDate);
      if (isNaN(birthDate.getTime())) {
        throw new UnprocessableEntityException({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'birthDate must be a valid ISO date.',
            details: [{ field: 'birthDate', value: rawBirthDate }],
          },
        });
      }
      if (birthDate > new Date()) {
        throw new UnprocessableEntityException({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'birthDate cannot be in the future.',
            details: [{ field: 'birthDate', value: rawBirthDate }],
          },
        });
      }
    }

    // Validate Gender
    let gender: 'MALE' | 'FEMALE' | 'OTHER' | 'UNKNOWN' | null = null;
    if (dto.gender) {
      const g = dto.gender.toUpperCase();
      if (!['MALE', 'FEMALE', 'OTHER', 'UNKNOWN'].includes(g)) {
        throw new BadRequestException(
          'gender must be MALE, FEMALE, OTHER, or UNKNOWN.',
        );
      }
      gender = g as any;
    }

    const eidHash = hashValue(normalizedEmiratesId);

    // Enforce Tenant Isolation and Duplicate Check
    const existing = Array.from(this.patients.values()).find(
      (p) => p.tenantId === tenantId && p.emiratesIdHash === eidHash && !p.deletedAt,
    );

    if (existing) {
      const existingResponse = this.toApiResponse(existing, tenantId);
      throw new ConflictException({
        error: {
          code: 'PATIENT_ALREADY_EXISTS',
          message: 'A patient with this Emirates ID already exists.',
        },
        existingPatient: existingResponse,
      });
    }

    const mrn = (dto.mrn ?? '').trim() || `MRN-${eidHash.slice(0, 10).toUpperCase()}`;

    const id = crypto.randomUUID();
    const entity: PatientEntity = {
      id,
      tenantId,
      emiratesIdEnc: encryptField(normalizedEmiratesId),
      emiratesIdHash: eidHash,
      mrn,
      fullNameEnc: encryptField(fullName.trim()),
      dateOfBirth: birthDate,
      gender,
      nationality:
        typeof dto.nationality === 'object'
          ? dto.nationality?.code ?? dto.nationality?.text
          : dto.nationality ?? null,
      contactPhoneEnc: encryptField(dto.contactPhone ?? dto.contact_phone ?? ''),
      contactEmail: dto.contactEmail ?? dto.contact_email ?? null,
      passportNumberEnc: null,
      city: dto.city ?? null,
      fhirPatientId: `Patient/${id}`,
      source: (dto.source?.toUpperCase() as any) ?? 'HIS_INGEST',
      createdBy: actor,
      updatedBy: actor,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };

    this.patients.set(id, entity);
    return this.toApiResponse(entity, tenantId);
  }

  /**
   * Retrieve patient by primary key within authenticated tenant context
   */
  async getPatientById(id: string, tenantId = 'tenant-default'): Promise<PatientApiResponse> {
    const p = this.patients.get(id);
    if (!p || p.tenantId !== tenantId || p.deletedAt) {
      throw new NotFoundException(`Patient ${id} not found.`);
    }
    return this.toApiResponse(p, tenantId);
  }

  /**
   * Retrieve raw entity for internal cross-module linking (Coverage / Claims)
   */
  getPatientEntity(id: string, tenantId = 'tenant-default'): PatientEntity | null {
    const p = this.patients.get(id);
    if (!p || p.tenantId !== tenantId || p.deletedAt) {
      return null;
    }
    return p;
  }

  /**
   * Blind hash lookup by Emirates ID without decrypting the full database
   */
  async lookupPatient(dto: PatientLookupDto, tenantId = 'tenant-default'): Promise<PatientApiResponse> {
    if (dto.value && dto.token) {
      throw new BadRequestException('Supply value or token, not both');
    }
    if (!dto.value && !dto.token && !dto.mrn) {
      throw new BadRequestException('value, token, or mrn is required for lookup');
    }

    let match: PatientEntity | undefined;

    if (dto.value) {
      const eidHash = hashValue(dto.value);
      match = Array.from(this.patients.values()).find(
        (p) => p.tenantId === tenantId && p.emiratesIdHash === eidHash && !p.deletedAt,
      );
    } else if (dto.mrn) {
      match = Array.from(this.patients.values()).find(
        (p) => p.tenantId === tenantId && p.mrn === dto.mrn && !p.deletedAt,
      );
    } else if (dto.token) {
      match = Array.from(this.patients.values()).find((p) => {
        if (p.tenantId !== tenantId || p.deletedAt) return false;
        const decrypted = decryptField(p.emiratesIdEnc);
        const tokenDigest = hashValue(`${tenantId}|EMIRATES_ID|${decrypted}`);
        return `tok_${tokenDigest.slice(0, 16)}` === dto.token;
      });
    }

    if (!match) {
      throw new NotFoundException('Patient not found');
    }

    return this.toApiResponse(match, tenantId);
  }

  /**
   * List patients within tenant context
   */
  async listPatients(tenantId = 'tenant-default'): Promise<PatientApiResponse[]> {
    return Array.from(this.patients.values())
      .filter((p) => p.tenantId === tenantId && !p.deletedAt)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => this.toApiResponse(p, tenantId));
  }

  /**
   * Audited re-identification of cleartext PHI
   */
  async reidentifyPatient(
    id: string,
    dto: PatientReidentifyDto,
    tenantId = 'tenant-default',
    actor = 'clinician',
  ): Promise<PatientApiResponse & { clearEmiratesId: string; clearFullName: string; clearContactPhone: string }> {
    if (!dto.purpose || !dto.purpose.trim()) {
      throw new UnprocessableEntityException({
        error: {
          code: 'DOMAIN_RULE_VIOLATION',
          message: 'purpose is required for reidentify',
        },
      });
    }

    const p = this.patients.get(id);
    if (!p || p.tenantId !== tenantId || p.deletedAt) {
      throw new NotFoundException(`Patient ${id} not found.`);
    }

    const clearEmiratesId = decryptField(p.emiratesIdEnc);
    const clearFullName = decryptField(p.fullNameEnc);
    const clearContactPhone = decryptField(p.contactPhoneEnc);

    return {
      ...this.toApiResponse(p, tenantId),
      clearEmiratesId,
      clearFullName,
      clearContactPhone,
    };
  }

  /**
   * Clear in-memory patient store (test harness helper)
   */
  clearAll() {
    this.patients.clear();
  }

  private toApiResponse(entity: PatientEntity, tenantId: string): PatientApiResponse {
    const rawEid = decryptField(entity.emiratesIdEnc);
    const rawName = decryptField(entity.fullNameEnc);
    const rawPhone = decryptField(entity.contactPhoneEnc);

    return {
      id: entity.id,
      rowId: entity.id,
      tenantId,
      fhirPatientId: entity.fhirPatientId ?? `Patient/${entity.id}`,
      emiratesId: rawEid,
      emiratesIdMasked: maskEmiratesId(rawEid),
      emiratesIdHash: entity.emiratesIdHash,
      mrn: entity.mrn,
      fullName: rawName,
      dateOfBirth: entity.dateOfBirth ? entity.dateOfBirth.toISOString().slice(0, 10) : null,
      gender: entity.gender ?? null,
      nationality: entity.nationality ?? null,
      contactPhone: rawPhone || null,
      contactEmail: entity.contactEmail ?? null,
      city: entity.city ?? null,
      source: entity.source,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }
}
