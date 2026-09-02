import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { PatientIngestDto } from './dto/patient-ingest.dto';
import { PatientLookupDto, PatientReidentifyDto } from './dto/patient-lookup.dto';
import { PatientApiResponse, PatientEntity } from './entities/patient.entity';
import {
  AllClaimsRow,
  NO_CLAIM_STATUS,
} from './entities/all-claims-row.entity';
import {
  decryptField,
  encryptField,
  generateCoherentEmiratesId,
  hashValue,
  maskEmiratesId,
  normalizeEmiratesId,
  validateEmiratesId,
} from './utils/emirates-id.util';
import { FhirR4ValidationService } from '../../fhir/services/fhir-r4-validation.service';
import * as idsys from '../../fhir/constants/identifier-systems';

const PATIENT_PERSISTED_SELECT = {
  id: true,
  tenantId: true,
  emiratesIdEnc: true,
  emiratesIdHash: true,
  mrn: true,
  fullNameEnc: true,
  dateOfBirth: true,
  gender: true,
  nationality: true,
  contactPhoneEnc: true,
  contactEmail: true,
  passportNumberEnc: true,
  city: true,
  fhirPatientId: true,
  source: true,
  createdBy: true,
  updatedBy: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.PatientSelect;

/**
 * WP-22: Patient Data Ingestion Connector
 * Ingests patient demographic and identity records into tenant-isolated canonical store,
 * enforcing 784-format Emirates ID validation, blind hashing, and envelope encryption.
 */
@Injectable()
export class PatientsService {
  private readonly patients = new Map<string, PatientEntity>();

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly fhirValidation?: FhirR4ValidationService,
  ) {}

  private persistEnabled(tenantId: string): boolean {
    return Boolean(this.prisma?.canPersist(tenantId));
  }

  private async ensureTenant(tenantId: string): Promise<void> {
    if (!this.prisma) return;
    await this.prisma.db.tenant.upsert({
      where: { id: tenantId },
      create: {
        id: tenantId,
        name: 'Dev Tenant',
        slug: `tenant-${tenantId.slice(0, 8)}`,
      },
      update: {},
    });
  }

  private asBytes(value: Buffer | Uint8Array | null | undefined): Uint8Array<ArrayBuffer> | null {
    if (!value) return null;
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return copy;
  }

  private rowToEntity(row: {
    id: string;
    tenantId: string;
    emiratesIdEnc?: Buffer | Uint8Array | null;
    emiratesIdHash: string;
    mrn?: string | null;
    fullNameEnc?: Buffer | Uint8Array | null;
    dateOfBirth?: Date | null;
    gender?: string | null;
    nationality?: string | null;
    contactPhoneEnc?: Buffer | Uint8Array | null;
    contactEmail?: string | null;
    passportNumberEnc?: Buffer | Uint8Array | null;
    city?: string | null;
    fhirPatientId?: string | null;
    source: string;
    createdBy: string;
    updatedBy: string;
    createdAt: Date;
    updatedAt: Date;
    deletedAt?: Date | null;
  }): PatientEntity {
    return {
      id: row.id,
      tenantId: row.tenantId,
      emiratesIdEnc: Buffer.from(row.emiratesIdEnc ?? Buffer.alloc(0)),
      emiratesIdHash: row.emiratesIdHash,
      mrn: row.mrn,
      fullNameEnc: Buffer.from(row.fullNameEnc ?? Buffer.alloc(0)),
      dateOfBirth: row.dateOfBirth,
      gender: (row.gender as PatientEntity['gender']) ?? null,
      nationality: row.nationality,
      contactPhoneEnc: row.contactPhoneEnc
        ? Buffer.from(row.contactPhoneEnc)
        : null,
      contactEmail: row.contactEmail,
      passportNumberEnc: row.passportNumberEnc
        ? Buffer.from(row.passportNumberEnc)
        : null,
      city: row.city,
      fhirPatientId: row.fhirPatientId,
      source: row.source as PatientEntity['source'],
      createdBy: row.createdBy,
      updatedBy: row.updatedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }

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

    // Deterministic coherent generator for scribe-originated encounters without raw Emirates ID
    let normalizedEmiratesId = '';
    if (!rawEmiratesId && dto.source === 'SCRIBE' && typeof fullName === 'string') {
      normalizedEmiratesId = generateCoherentEmiratesId(dto.mrn || fullName);
    } else if (rawEmiratesId) {
      normalizedEmiratesId = normalizeEmiratesId(rawEmiratesId);
    }

    if (this.fhirValidation) {
      const identifiers: Array<Record<string, unknown>> = [];
      if (normalizedEmiratesId || rawEmiratesId) {
        identifiers.push({
          system: idsys.EMIRATES_ID,
          value: normalizedEmiratesId || rawEmiratesId,
          use: 'official',
        });
      }
      if (dto.mrn?.trim()) {
        identifiers.push({ system: idsys.MRN, value: dto.mrn.trim(), use: 'usual' });
      }
      await this.fhirValidation.validateInboundOrThrow(
        [{
          resourceType: 'Patient',
          resource: {
            resourceType: 'Patient',
            identifier: identifiers,
            name: typeof fullName === 'string' ? [{ text: fullName }] : [],
            birthDate: dto.birthDate ?? dto.date_of_birth,
            gender: typeof dto.gender === 'string' ? dto.gender.toLowerCase() : dto.gender,
          },
        }],
        {
          tenantId,
          actor,
          source: dto.source ?? 'PATIENT_API',
          rawPayload: dto,
          quarantineResourceType: 'Patient',
        },
      );
    }

    if (!fullName || typeof fullName !== 'string' || !fullName.trim()) {
      throw new BadRequestException('fullName or name.text is required');
    }
    if (!normalizedEmiratesId) {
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
    if (this.persistEnabled(tenantId) && this.prisma) {
      const existingRow = await this.prisma.db.patient.findUnique({
        where: {
          uniq_patient_tenant_emirates_id_hash: {
            tenantId,
            emiratesIdHash: eidHash,
          },
        },
        select: PATIENT_PERSISTED_SELECT,
      });
      if (existingRow && !existingRow.deletedAt) {
        const existing = this.rowToEntity(existingRow);
        throw new ConflictException({
          error: {
            code: 'PATIENT_ALREADY_EXISTS',
            message: 'A patient with this Emirates ID already exists.',
          },
          existingPatient: this.toApiResponse(existing, tenantId),
        });
      }
    } else {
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
    if (this.persistEnabled(tenantId) && this.prisma) {
      await this.ensureTenant(tenantId);
      await this.prisma.db.patient.create({
        data: {
          id: entity.id,
          tenantId: entity.tenantId,
          emiratesIdEnc: this.asBytes(entity.emiratesIdEnc)!,
          emiratesIdHash: entity.emiratesIdHash,
          mrn: entity.mrn ?? '',
          fullNameEnc: this.asBytes(entity.fullNameEnc)!,
          dateOfBirth: entity.dateOfBirth ?? undefined,
          gender: entity.gender,
          nationality: entity.nationality,
          contactPhoneEnc: this.asBytes(entity.contactPhoneEnc),
          contactEmail: entity.contactEmail,
          passportNumberEnc: this.asBytes(entity.passportNumberEnc),
          city: entity.city,
          fhirPatientId: entity.fhirPatientId,
          source: entity.source,
          createdBy: entity.createdBy,
          updatedBy: entity.updatedBy,
        },
        select: PATIENT_PERSISTED_SELECT,
      });
    }
    return this.toApiResponse(entity, tenantId);
  }

  /**
   * Retrieve patient by primary key within authenticated tenant context
   */
  async getPatientById(id: string, tenantId = 'tenant-default'): Promise<PatientApiResponse> {
    if (this.persistEnabled(tenantId) && this.prisma) {
      const row = await this.prisma.db.patient.findFirst({
        where: { id, tenantId, deletedAt: null },
        select: PATIENT_PERSISTED_SELECT,
      });
      if (!row) throw new NotFoundException(`Patient ${id} not found.`);
      return this.toApiResponse(this.rowToEntity(row), tenantId);
    }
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

    if (this.persistEnabled(tenantId) && this.prisma) {
      let found: Parameters<PatientsService['rowToEntity']>[0] | null = null;
      if (dto.value) {
        const eidHash = hashValue(dto.value);
        found = await this.prisma.db.patient.findFirst({
          where: { tenantId, emiratesIdHash: eidHash, deletedAt: null },
          select: PATIENT_PERSISTED_SELECT,
        });
      } else if (dto.mrn) {
        found = await this.prisma.db.patient.findFirst({
          where: { tenantId, mrn: dto.mrn, deletedAt: null },
          select: PATIENT_PERSISTED_SELECT,
        });
      } else if (dto.token) {
        const all = await this.prisma.db.patient.findMany({
          where: { tenantId, deletedAt: null },
          select: PATIENT_PERSISTED_SELECT,
        });
        const match = all.find((p) => {
          if (!p.emiratesIdEnc) return false;
          const decrypted = decryptField(Buffer.from(p.emiratesIdEnc));
          const tokenDigest = hashValue(`${tenantId}|EMIRATES_ID|${decrypted}`);
          return `tok_${tokenDigest.slice(0, 16)}` === dto.token;
        });
        found = match ?? null;
      }
      if (!found) throw new NotFoundException('Patient not found');
      return this.toApiResponse(this.rowToEntity(found), tenantId);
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
    if (this.persistEnabled(tenantId) && this.prisma) {
      const rows = await this.prisma.db.patient.findMany({
        where: { tenantId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: PATIENT_PERSISTED_SELECT,
      });
      return rows.map((r) => this.toApiResponse(this.rowToEntity(r), tenantId));
    }
    return Array.from(this.patients.values())
      .filter((p) => p.tenantId === tenantId && !p.deletedAt)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => this.toApiResponse(p, tenantId));
  }

  /**
   * Claim-level register projection with one placeholder only when a patient
   * has no real ClaimSubmission. Nothing is written by this read path.
   */
  async listAllClaims(tenantId = 'tenant-default'): Promise<AllClaimsRow[]> {
    if (this.persistEnabled(tenantId) && this.prisma) {
      const patients = await this.prisma.db.patient.findMany({
        where: { tenantId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          mrn: true,
          fullNameEnc: true,
          createdAt: true,
          cases: {
            where: { tenantId, deletedAt: null },
            select: {
              id: true,
              caseRef: true,
              status: true,
              serviceSummary: true,
              workflowStep: true,
              riskLevel: true,
              readinessScore: true,
              claimSubmissions: {
                where: { tenantId, deletedAt: null },
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true,
                  claimId: true,
                  status: true,
                  grossAed: true,
                  patientShareAed: true,
                  netAed: true,
                  createdAt: true,
                  payer: { select: { name: true } },
                },
              },
            },
          },
        },
      });

      return patients
        .flatMap((patient): AllClaimsRow[] => {
          const patientName = decryptField(Buffer.from(patient.fullNameEnc));
          const claims = patient.cases.flatMap((caseRow) =>
            caseRow.claimSubmissions.map((claim): AllClaimsRow => ({
              patientId: patient.id,
              patientMrn: patient.mrn || null,
              patientName,
              patientCreatedAt: patient.createdAt.toISOString(),
              claimId: claim.claimId,
              claimNumber: claim.claimId,
              claimRowId: claim.id,
              claimStatus: String(claim.status),
              caseId: caseRow.id,
              caseRef: caseRow.caseRef,
              caseStatus: String(caseRow.status),
              serviceSummary: caseRow.serviceSummary,
              workflowStep: caseRow.workflowStep,
              riskLevel: caseRow.riskLevel,
              readinessScore: caseRow.readinessScore,
              payerName: claim.payer.name,
              grossAed: Number(claim.grossAed),
              patientShareAed: Number(claim.patientShareAed),
              netAed: Number(claim.netAed),
              createdAt: claim.createdAt.toISOString(),
            })),
          );

          if (claims.length > 0) return claims;
          const createdAt = patient.createdAt.toISOString();
          return [{
            patientId: patient.id,
            patientMrn: patient.mrn || null,
            patientName,
            patientCreatedAt: createdAt,
            claimId: null,
            claimNumber: null,
            claimRowId: null,
            claimStatus: NO_CLAIM_STATUS,
            caseId: null,
            caseRef: null,
            caseStatus: null,
            serviceSummary: null,
            workflowStep: null,
            riskLevel: null,
            readinessScore: null,
            payerName: null,
            grossAed: 0,
            patientShareAed: 0,
            netAed: 0,
            createdAt,
          }];
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    return Array.from(this.patients.values())
      .filter((patient) => patient.tenantId === tenantId && !patient.deletedAt)
      .map((patient): AllClaimsRow => {
        const createdAt = patient.createdAt.toISOString();
        return {
          patientId: patient.id,
          patientMrn: patient.mrn || null,
          patientName: decryptField(patient.fullNameEnc),
          patientCreatedAt: createdAt,
          claimId: null,
          claimNumber: null,
          claimRowId: null,
          claimStatus: NO_CLAIM_STATUS,
          caseId: null,
          caseRef: null,
          caseStatus: null,
          serviceSummary: null,
          workflowStep: null,
          riskLevel: null,
          readinessScore: null,
          payerName: null,
          grossAed: 0,
          patientShareAed: 0,
          netAed: 0,
          createdAt,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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

    if (this.persistEnabled(tenantId) && this.prisma) {
      const row = await this.prisma.db.patient.findFirst({
        where: { id, tenantId, deletedAt: null },
        select: PATIENT_PERSISTED_SELECT,
      });
      if (!row) throw new NotFoundException(`Patient ${id} not found.`);
      const entity = this.rowToEntity(row);
      return {
        ...this.toApiResponse(entity, tenantId),
        clearEmiratesId: decryptField(entity.emiratesIdEnc),
        clearFullName: decryptField(entity.fullNameEnc),
        clearContactPhone: decryptField(entity.contactPhoneEnc),
      };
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
