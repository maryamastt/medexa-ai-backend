import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ActivityCodeSystem,
  DiagnosisType,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  apiError,
  domainRuleViolation,
  idempotencyConflict,
  invalidState,
  missingTenant,
  notFoundError,
  preconditionFailed,
  validationFailed,
} from './common/api-error';
import {
  CreateEncounterDto,
  DiagnosisInputDto,
  ReplaceDiagnosesDto,
  ReplaceServiceLinesDto,
  ServiceLineInputDto,
  UpdateEncounterDto,
} from './dto/encounter.dto';
import { FhirStructuralValidator } from './ports/fhir-structural.validator';
import { TerminologyValidator } from './ports/terminology.validator';
import { EncounterIdempotencyStore } from './services/idempotency.store';
import { isPassingEligibilityState } from '../eligibility/services/eligibility-outcome-sync';
import {
  API_CLASS_TO_DB,
  API_CODE_SYSTEM_TO_DB,
  API_DX_TO_DB,
  serializeEncounter,
  type EncounterDetail,
} from './serializers/encounter.serializer';

const DETAIL_INCLUDE = {
  diagnoses: { orderBy: { ordinal: 'asc' as const } },
  serviceLines: { include: { observations: true } },
  supportingDocuments: { orderBy: { createdAt: 'asc' as const } },
} as const;

export type ListEncountersQuery = {
  patientId?: string;
  class?: string;
  facilityId?: string;
  status?: 'OPEN' | 'ATTESTED';
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
};

@Injectable()
export class EncountersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: EncounterIdempotencyStore,
    private readonly fhir: FhirStructuralValidator,
    private readonly terminology: TerminologyValidator,
  ) {}

  async create(
    dto: CreateEncounterDto,
    tenantId: string | undefined,
    actor: string,
    idempotencyKey?: string,
  ) {
    const tid = this.requireTenant(tenantId);
    await this.fhir.validateEncounterCreate(dto as unknown as Record<string, unknown>, {
      tenantId: tid,
      actor,
      source: 'ENCOUNTER_API',
    });

    if (idempotencyKey) {
      const hash = this.idempotency.bodyHash(dto);
      const existing = await this.idempotency.lookup(tid, idempotencyKey);
      if (existing) {
        if (existing.bodyHash !== hash) {
          throw idempotencyConflict(
            'Idempotency-Key was reused with a different request body.',
          );
        }
        return this.getOne(existing.encounterId, tid);
      }
    }

    const encounterType = API_CLASS_TO_DB[dto.class];
    if (!encounterType) {
      throw validationFailed(`Unknown encounter class: ${dto.class}`);
    }

    const diagnoses = dto.diagnoses ?? [];
    const serviceLines = dto.serviceLines ?? [];
    await this.validateEncounterTerminology(dto, tid, diagnoses, serviceLines);

    await this.assertPatient(tid, dto.patientId);
    if (dto.coverageId) await this.assertCoverage(tid, dto.coverageId);
    await this.assertVisitCanProceed(tid, dto.visitId, dto.patientId);

    const created = await this.prisma.$transaction(async (tx) => {
      const encounter = await tx.encounter.create({
        data: {
          tenantId: tid,
          patientId: dto.patientId,
          visitId: dto.visitId,
          coverageId: dto.coverageId ?? null,
          facilityId: dto.facilityId,
          clinicianId: dto.clinician,
          encounterType,
          startAt: new Date(dto.period.start),
          endAt: dto.period.end ? new Date(dto.period.end) : null,
          version: 1,
          createdBy: actor,
          updatedBy: actor,
        },
      });

      if (diagnoses.length) {
        await tx.diagnosis.createMany({
          data: this.diagnosisRows(tid, encounter.id, diagnoses, actor),
        });
      }
      for (const line of serviceLines) {
        await this.createServiceLine(tx, tid, encounter.id, line, actor);
      }

      return encounter.id;
    });

    if (idempotencyKey) {
      await this.idempotency.save(tid, idempotencyKey, this.idempotency.bodyHash(dto), created);
    }

    return this.getOne(created, tid);
  }

  async list(tenantId: string | undefined, query: ListEncountersQuery) {
    const tid = this.requireTenant(tenantId);
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));

    const where: Prisma.EncounterWhereInput = {
      tenantId: tid,
      deletedAt: null,
    };
    if (query.patientId) where.patientId = query.patientId;
    if (query.facilityId) where.facilityId = query.facilityId;
    if (query.class) {
      const mapped = API_CLASS_TO_DB[query.class];
      if (!mapped) throw validationFailed(`Unknown encounter class filter: ${query.class}`);
      where.encounterType = mapped;
    }
    if (query.status === 'OPEN') where.attestedAt = null;
    if (query.status === 'ATTESTED') where.attestedAt = { not: null };
    if (query.from || query.to) {
      where.startAt = {};
      if (query.from) where.startAt.gte = new Date(query.from);
      if (query.to) where.startAt.lte = new Date(query.to);
    }

    const [total, rows] = await Promise.all([
      this.prisma.encounter.count({ where }),
      this.prisma.encounter.findMany({
        where,
        include: DETAIL_INCLUDE,
        orderBy: { startAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      data: rows.map((r) => serializeEncounter(r as EncounterDetail)),
      page,
      pageSize,
      total,
    };
  }

  async getOne(encounterId: string, tenantId: string | undefined) {
    const tid = this.requireTenant(tenantId);
    const row = await this.loadDetail(tid, encounterId);
    return serializeEncounter(row);
  }

  async patch(
    encounterId: string,
    dto: UpdateEncounterDto,
    tenantId: string | undefined,
    actor: string,
    ifMatch?: string,
  ) {
    const tid = this.requireTenant(tenantId);
    const current = await this.loadDetail(tid, encounterId);
    this.assertEditable(current);
    this.assertIfMatch(current.version, ifMatch);

    if (dto.facilityId) {
      await this.terminology.assertFacility(dto.facilityId, tid, 'facilityId');
    }
    if (dto.clinician) {
      await this.terminology.assertClinician(dto.clinician, tid, 'clinician');
    }

    if (dto.coverageId) await this.assertCoverage(tid, dto.coverageId);
    if (dto.class && !API_CLASS_TO_DB[dto.class]) {
      throw validationFailed(`Unknown encounter class: ${dto.class}`);
    }

    await this.prisma.encounter.update({
      where: { id: encounterId },
      data: {
        ...(dto.coverageId !== undefined ? { coverageId: dto.coverageId } : {}),
        ...(dto.class ? { encounterType: API_CLASS_TO_DB[dto.class] } : {}),
        ...(dto.facilityId !== undefined ? { facilityId: dto.facilityId } : {}),
        ...(dto.clinician !== undefined ? { clinicianId: dto.clinician } : {}),
        ...(dto.period?.start ? { startAt: new Date(dto.period.start) } : {}),
        ...(dto.period && 'end' in dto.period
          ? { endAt: dto.period.end ? new Date(dto.period.end) : null }
          : {}),
        version: { increment: 1 },
        updatedBy: actor,
      },
    });

    return this.getOne(encounterId, tid);
  }

  async replaceDiagnoses(
    encounterId: string,
    dto: ReplaceDiagnosesDto,
    tenantId: string | undefined,
    actor: string,
    ifMatch?: string,
  ) {
    const tid = this.requireTenant(tenantId);
    const current = await this.loadDetail(tid, encounterId);
    this.assertEditable(current);
    this.assertIfMatch(current.version, ifMatch);

    await this.fhir.validateDiagnoses(
      dto.diagnoses as unknown as Record<string, unknown>[],
      { tenantId: tid, actor, source: 'ENCOUNTER_DIAGNOSIS_API', encounterId },
    );
    await this.validateDiagnosisInputs(dto.diagnoses);

    await this.prisma.$transaction(async (tx) => {
      await tx.diagnosis.deleteMany({ where: { encounterId, tenantId: tid } });
      if (dto.diagnoses.length) {
        await tx.diagnosis.createMany({
          data: this.diagnosisRows(tid, encounterId, dto.diagnoses, actor),
        });
      }
      await tx.encounter.update({
        where: { id: encounterId },
        data: { version: { increment: 1 }, updatedBy: actor },
      });
    });

    return this.getOne(encounterId, tid);
  }

  async replaceServiceLines(
    encounterId: string,
    dto: ReplaceServiceLinesDto,
    tenantId: string | undefined,
    actor: string,
    ifMatch?: string,
  ) {
    const tid = this.requireTenant(tenantId);
    const current = await this.loadDetail(tid, encounterId);
    this.assertEditable(current);
    this.assertIfMatch(current.version, ifMatch);

    await this.fhir.validateServiceLines(
      dto.serviceLines as unknown as Record<string, unknown>[],
      { tenantId: tid, actor, source: 'ENCOUNTER_SERVICE_LINE_API', encounterId },
    );
    await this.validateServiceLineInputs(dto.serviceLines, tid);

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.serviceLine.findMany({
        where: { encounterId, tenantId: tid },
        select: { id: true },
      });
      const ids = existing.map((e) => e.id);
      if (ids.length) {
        await tx.activityObservation.deleteMany({ where: { serviceLineId: { in: ids } } });
        await tx.serviceLine.deleteMany({ where: { id: { in: ids } } });
      }
      for (const line of dto.serviceLines) {
        await this.createServiceLine(tx, tid, encounterId, line, actor);
      }
      await tx.encounter.update({
        where: { id: encounterId },
        data: { version: { increment: 1 }, updatedBy: actor },
      });
    });

    return this.getOne(encounterId, tid);
  }

  private async loadDetail(tenantId: string, encounterId: string): Promise<EncounterDetail> {
    const row = await this.prisma.encounter.findFirst({
      where: { id: encounterId, tenantId, deletedAt: null },
      include: DETAIL_INCLUDE,
    });
    if (!row) throw notFoundError(`Encounter ${encounterId} not found.`);
    return row as EncounterDetail;
  }

  private requireTenant(tenantId?: string): string {
    if (!tenantId) throw missingTenant();
    return tenantId;
  }

  private async assertPatient(tenantId: string, patientId: string): Promise<void> {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, tenantId, deletedAt: null },
    });
    if (!patient) {
      throw notFoundError(`Patient ${patientId} not found for this tenant.`);
    }
  }

  private async assertCoverage(tenantId: string, coverageId: string): Promise<void> {
    const coverage = await this.prisma.coverage.findFirst({
      where: { id: coverageId, tenantId, deletedAt: null },
    });
    if (!coverage) {
      throw notFoundError(`Coverage ${coverageId} not found for this tenant.`);
    }
  }

  /** WP-167/168/169 → WP-24: only ELIGIBLE or BYPASSED visits may open an encounter. */
  private async assertVisitCanProceed(
    tenantId: string,
    visitId: string,
    patientId: string,
  ): Promise<void> {
    const visit = await this.prisma.visit.findFirst({
      where: { id: visitId, tenantId, deletedAt: null },
    });
    if (!visit) {
      throw notFoundError(`Visit ${visitId} not found for this tenant.`);
    }
    if (visit.patientId !== patientId) {
      throw validationFailed('Encounter patientId does not match the linked Visit.');
    }
    if (!isPassingEligibilityState(String(visit.eligibilityState))) {
      throw domainRuleViolation(
        `Visit eligibility state ${visit.eligibilityState} does not permit encounter creation. ELIGIBLE or BYPASSED is required.`,
        [{ visitId, eligibilityState: String(visit.eligibilityState) }],
      );
    }
  }

  private assertEditable(row: EncounterDetail): void {
    if (row.attestedAt) {
      throw invalidState(
        'Encounter is ATTESTED; diagnoses and service lines cannot be edited. Use claim-correction path after Case creation.',
      );
    }
  }

  private assertIfMatch(version: number, ifMatch?: string): void {
    if (ifMatch == null || ifMatch === '') {
      throw apiError(
        'VALIDATION_FAILED',
        'If-Match header with the current encounter version is required.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const parsed = this.parseIfMatch(ifMatch);
    if (parsed !== version) {
      throw preconditionFailed(
        `If-Match version ${parsed} does not match current version ${version}.`,
      );
    }
  }

  private parseIfMatch(raw: string): number {
    const cleaned = raw.trim().replace(/^W\//i, '').replace(/"/g, '');
    const n = Number(cleaned);
    if (!Number.isInteger(n) || n < 1) {
      throw validationFailed(`Invalid If-Match value: ${raw}`);
    }
    return n;
  }

  private async validateDiagnosisInputs(items: DiagnosisInputDto[]): Promise<void> {
    for (let index = 0; index < items.length; index += 1) {
      const d = items[index];
      await this.terminology.assertDiagnosisCode(d.code, `diagnoses[${index}].code`);
      if (!API_DX_TO_DB[d.type]) {
        throw validationFailed(`Unknown diagnosis type: ${d.type}`);
      }
    }
    const principals = items.filter((d) => d.type === 'PRINCIPAL');
    if (principals.length > 1) {
      throw validationFailed('At most one PRINCIPAL diagnosis is allowed.');
    }
  }

  private async validateServiceLineInputs(
    items: ServiceLineInputDto[],
    tenantId?: string,
  ): Promise<void> {
    for (let index = 0; index < items.length; index += 1) {
      const line = items[index];
      const system = line.codeSystem ?? 'CPT';
      await this.terminology.assertActivityCode(line.code, system, `serviceLines[${index}].code`);
      if (tenantId) {
        await this.terminology.assertClinician(
          line.clinicianLicenceId,
          tenantId,
          `serviceLines[${index}].clinicianLicenceId`,
        );
      }
      if (line.codeSystem && !API_CODE_SYSTEM_TO_DB[line.codeSystem]) {
        throw validationFailed(`Unknown codeSystem: ${line.codeSystem}`);
      }
    }
  }

  private async validateEncounterTerminology(
    dto: CreateEncounterDto,
    tenantId: string,
    diagnoses: DiagnosisInputDto[],
    serviceLines: ServiceLineInputDto[],
  ): Promise<void> {
    await this.terminology.assertFacility(dto.facilityId, tenantId, 'facilityId');
    await this.terminology.assertClinician(dto.clinician, tenantId, 'clinician');
    await this.validateDiagnosisInputs(diagnoses);
    await this.validateServiceLineInputs(serviceLines, tenantId);
  }

  private diagnosisRows(
    tenantId: string,
    encounterId: string,
    items: DiagnosisInputDto[],
    actor: string,
  ) {
    return items.map((d, index) => {
      const type = API_DX_TO_DB[d.type];
      return {
        tenantId,
        encounterId,
        caseId: null as string | null,
        code: d.code.trim(),
        description: d.description?.trim() || d.code.trim(),
        type,
        isPrimary: type === DiagnosisType.Principal,
        ordinal: d.ordinal ?? index + 1,
        createdBy: actor,
        updatedBy: actor,
      };
    });
  }

  private async createServiceLine(
    tx: Prisma.TransactionClient,
    tenantId: string,
    encounterId: string,
    line: ServiceLineInputDto,
    actor: string,
  ) {
    const codeSystem =
      API_CODE_SYSTEM_TO_DB[line.codeSystem ?? 'CPT'] ?? ActivityCodeSystem.CPT;
    const created = await tx.serviceLine.create({
      data: {
        tenantId,
        encounterId,
        caseId: null,
        activityId: line.activityId ?? '',
        code: line.code.trim(),
        codeSystem,
        description: line.description?.trim() || line.code.trim(),
        quantity: line.quantity ?? 1,
        netAed: line.net,
        requestedAmountAed: line.net,
        clinicianId: line.clinicianLicenceId,
        priorAuthorizationId: line.priorAuthorizationId ?? null,
        createdBy: actor,
        updatedBy: actor,
      },
    });
    for (const obs of line.observations ?? []) {
      await tx.activityObservation.create({
        data: {
          tenantId,
          serviceLineId: created.id,
          obsType: obs.type,
          code: obs.code,
          value: obs.value ?? null,
          valueType: obs.valueType ?? null,
        },
      });
    }
  }
}
