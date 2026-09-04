import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { findPatientRowByEmiratesId } from '../../modules/patients/utils/emirates-id-lookup.util';
import { persistVisitEligibilityState, toApiEligibilityOutcome } from '../eligibility/services/eligibility-outcome-sync';
import { EligibilityError } from '../eligibility/eligibility.error';
import { EligibilityOutcome } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Visit } from './entities/visit.entity';

const CPT_REFERENCE: Record<string, [string, string]> = {
  '72148': ['MRI lumbar spine without contrast', 'Radiology'],
  '70450': ['CT head or brain without contrast', 'Radiology'],
  '97110': ['Therapeutic exercises', 'Medicine'],
  '99213': ['Established patient outpatient visit', 'Evaluation and Management'],
  '99214': ['Established patient outpatient visit, moderate complexity', 'Evaluation and Management'],
  '20610': ['Major joint or bursa aspiration/injection', 'Musculoskeletal System'],
};

@Injectable()
export class VisitService {
  constructor(
    @InjectRepository(Visit) private readonly visits: Repository<Visit>,
    @InjectRepository(Patient) private readonly patients: Repository<Patient>,
    @InjectRepository(Coverage) private readonly coverages: Repository<Coverage>,
    @InjectRepository(Facility) private readonly facilities: Repository<Facility>,
  ) {}

  async list(tenantId: string): Promise<Array<Record<string, unknown>>> {
    const visits = await this.visits.find({ where: { tenantId }, order: { checkedInAt: 'DESC' } });
    return visits.map(mapVisit);
  }

  async get(tenantId: string, visitId: string): Promise<Record<string, unknown>> {
    const visit = await this.visits.findOne({ where: { tenantId, id: visitId } });
    if (!visit) throw new EligibilityError('VISIT_NOT_FOUND', 'The Visit was not found.', 404);
    return mapVisit(visit);
  }

  async create(tenantId: string, userId: string, input: CreateVisitDto): Promise<{ visit: Visit; reused: boolean }> {
    const department = normalizeDepartment(input.department);
    if (!department) throw new EligibilityError('INVALID_DEPARTMENT', 'Department is required.', 400);
    const facility = await this.facilities.findOne({ where: { tenantId, code: input.facilityId.trim(), active: true } });
    if (!facility) throw new EligibilityError('FACILITY_NOT_FOUND', 'The selected facility is not active for this tenant.', 404);
    const patient = await findPatientRowByEmiratesId(this.patients, tenantId, input.emiratesId);
    if (!patient) throw new EligibilityError('PATIENT_NOT_FOUND', 'No patient was found for the supplied Emirates ID.', 404);
    let coverage: Coverage | null = null;
    if (input.coverageId) {
      coverage = await this.coverages.findOne({ where: { tenantId, id: input.coverageId, patientId: patient.id }, relations: { payer: true, patient: true } });
      if (!coverage) throw new EligibilityError('COVERAGE_NOT_FOUND', 'Coverage was not found for this patient.', 404);
    }
    const service = parseService(input.serviceType);
    const registeredOn = new Date().toISOString().slice(0, 10);
    const departmentKey = department.toLocaleLowerCase();

    // WP-168 / WP idempotency: same patient + department + service date (+ coverage + CPT)
    // reuses the Visit. A different department always creates a new Visit so Eligibility
    // cannot be served from another department's check.
    const existing = await this.visits.findOne({
      where: {
        tenantId,
        patientId: patient.id,
        departmentKey,
        registeredOn,
        coverageId: coverage?.id ?? IsNull(),
        requestedCptCode: service.code,
      },
      order: { checkedInAt: 'DESC' },
    });
    if (existing) {
      return { visit: existing, reused: true };
    }

    // Prisma owns the visit table; TypeORM save/insert has been omitting audit
    // columns (created_by) even when set on the entity. Use an explicit INSERT.
    const now = new Date();
    const id = randomUUID();
    await this.visits.query(
      `INSERT INTO visit (
         id, tenant_id, patient_id, coverage_id, facility_id, department, department_key,
         visit_type, requested_cpt_code, service_description, benefit_category, service_context_source,
         registered_on, checked_in_at, checked_in_by, eligibility_state,
         eligibility_reference, bypass_reason, bypass_reconciled_at, closed_at,
         created_by, updated_by, created_at, updated_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7,
         $8, $9, $10, $11, $12,
         $13::date, $14::timestamptz, $15::uuid, $16,
         $17, $18, $19::timestamptz, $20::timestamptz,
         $21, $22, $23::timestamptz, $24::timestamptz
       )`,
      [
        id,
        tenantId,
        patient.id,
        coverage?.id ?? null,
        facility.code,
        department,
        departmentKey,
        input.visitType,
        service.code,
        service.description,
        service.category,
        input.serviceContextSource,
        registeredOn,
        now.toISOString(),
        userId,
        persistVisitEligibilityState(EligibilityOutcome.PENDING),
        null,
        null,
        null,
        null,
        userId,
        userId,
        now.toISOString(),
        now.toISOString(),
      ],
    );
    const visit = await this.visits.findOneOrFail({ where: { tenantId, id } });
    return { visit, reused: false };
  }
}

export function normalizeDepartment(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function parseService(value: string): { code: string; description: string; category: string } {
  const match = /^\s*(\d{5})(?:\s*[-–—]\s*(.+))?\s*$/.exec(value);
  if (!match || !CPT_REFERENCE[match[1]]) throw new EligibilityError('INVALID_SERVICE_TYPE', 'Service Type is not present in the configured CPT reference dictionary.', 400);
  const [defaultDescription, category] = CPT_REFERENCE[match[1]];
  return { code: match[1], description: match[2]?.trim() || defaultDescription, category };
}

export function mapVisit(visit: Visit): Record<string, unknown> {
  return {
    id: visit.id, tenantId: visit.tenantId, patientId: visit.patientId, coverageId: visit.coverageId,
    facilityId: visit.facilityId, department: visit.department,
    requestedService: visit.requestedCptCode ? { cptCode: visit.requestedCptCode, serviceDescription: visit.serviceDescription, benefitCategory: visit.benefitCategory, source: visit.serviceContextSource } : null,
    visitType: visit.visitType, registeredAt: visit.checkedInAt.toISOString(), registeredOn: visit.registeredOn,
    registeredBy: visit.checkedInBy, eligibilityState: toApiEligibilityOutcome(visit.eligibilityState),
    eligibilityReference: visit.eligibilityReference, closedAt: visit.closedAt?.toISOString() ?? null,
  };
}

