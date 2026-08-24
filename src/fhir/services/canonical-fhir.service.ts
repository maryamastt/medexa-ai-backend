import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { getCurrentTenantId, requireCurrentTenantId } from '../../common/tenancy/tenant-context';
import { caseToFhirClaim } from '../mappers/claim.mapper';
import { patientToFhir } from '../mappers/patient.mapper';
import { coverageToFhir } from '../mappers/coverage.mapper';
import { encounterToFhir } from '../mappers/encounter.mapper';
import { conditionToFhir } from '../mappers/condition.mapper';
import { procedureToFhir } from '../mappers/procedure.mapper';
import { auditEventToFhir } from '../mappers/audit-event.mapper';
import { provenanceToFhir } from '../mappers/provenance.mapper';
import { validateOrRaise } from '../validators/fhir-validator';

const CASE_INCLUDE = {
  payer: true,
  patient: true,
  encounter: true,
  coverage: { include: { payer: true, tpa: true } },
  diagnoses: { orderBy: { ordinal: 'asc' as const } },
  serviceLines: { include: { observations: true } },
} as const;

/**
 * Group D canonical FHIR read API — maps LLD tables → FHIR resources.
 * Mappers are read-only; WP-41 validates Claim before Group H consumption.
 */
@Injectable()
export class CanonicalFhirService {
  constructor(private readonly prisma: PrismaService) {}

  private tenantFilter(explicit?: string): string {
    return explicit ?? getCurrentTenantId() ?? requireCurrentTenantId();
  }

  async getPatient(patientId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.patient.findFirstOrThrow({
      where: { id: patientId, tenantId: tid, deletedAt: null },
    });
    const fhir = patientToFhir(row);
    validateOrRaise(fhir, 'Patient');
    return fhir;
  }

  async getCoverage(coverageId: string, tenantId?: string, patientId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.coverage.findFirstOrThrow({
      where: { id: coverageId, tenantId: tid, deletedAt: null },
      include: { payer: true, tpa: true },
    });
    const fhir = coverageToFhir(row, patientId);
    validateOrRaise(fhir, 'Coverage');
    return fhir;
  }

  /**
   * WP-35 / WP-71 entry — Group H consumes canonical Claim via this method.
   * WP-41 schema validation runs before return.
   */
  async getClaimForCase(caseId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const caseRow = await this.prisma.case.findFirstOrThrow({
      where: { id: caseId, tenantId: tid, deletedAt: null },
      include: CASE_INCLUDE,
    });
    const fhir = caseToFhirClaim({
      id: caseRow.id,
      caseRef: caseRow.caseRef,
      createdAt: caseRow.createdAt,
      tenantId: caseRow.tenantId,
      payer: caseRow.payer,
      patient: caseRow.patient,
      encounter: caseRow.encounter,
      coverage: caseRow.coverage,
      diagnoses: caseRow.diagnoses,
      serviceLines: caseRow.serviceLines,
    });
    validateOrRaise(fhir, 'Claim');
    return fhir;
  }

  async getEncounter(encounterId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.encounter.findFirstOrThrow({
      where: { id: encounterId, tenantId: tid, deletedAt: null },
      include: {
        patient: true,
        case: { select: { caseRef: true } },
      },
    });
    const fhir = encounterToFhir(row);
    validateOrRaise(fhir, 'Encounter');
    return fhir;
  }

  async getCondition(diagnosisId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.diagnosis.findFirstOrThrow({
      where: { id: diagnosisId, tenantId: tid, deletedAt: null },
      include: {
        case: { include: { patient: true } },
        encounter: true,
      },
    });
    const fhir = conditionToFhir(row);
    validateOrRaise(fhir, 'Condition');
    return fhir;
  }

  async getProcedure(serviceLineId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.serviceLine.findFirstOrThrow({
      where: { id: serviceLineId, tenantId: tid, deletedAt: null },
      include: {
        case: { include: { patient: true, encounter: true } },
        encounter: true,
      },
    });
    const fhir = procedureToFhir(row);
    validateOrRaise(fhir, 'Procedure');
    return fhir;
  }

  async getAuditEvent(eventId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.auditEvent.findFirstOrThrow({
      where: { id: eventId, tenantId: tid },
      include: { case: { select: { caseRef: true } } },
    });
    const fhir = auditEventToFhir(row);
    validateOrRaise(fhir, 'AuditEvent');
    return fhir;
  }

  async getProvenance(provenanceId: string, tenantId?: string) {
    const tid = this.tenantFilter(tenantId);
    const row = await this.prisma.provenance.findFirstOrThrow({
      where: { id: provenanceId, tenantId: tid },
    });
    const fhir = provenanceToFhir(row);
    validateOrRaise(fhir, 'Provenance');
    return fhir;
  }
}
