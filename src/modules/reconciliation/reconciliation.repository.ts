import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  CaseStatus,
  CaseSubmissionStatus,
  ClaimSubmissionStatus,
  Prisma,
} from '@prisma/client';
import { createHash } from 'crypto';
import {
  decryptField,
  encryptField,
  hashValue,
} from '../patients/utils/emirates-id.util';
import { PrismaService, type DbClient } from '../../infrastructure/prisma/prisma.service';
import {
  isUuid,
  tenantAls,
  uuidFromSeed,
} from '../../common/tenancy/tenant-context';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  ServiceLineReference,
  VarianceEntity,
} from './entities/reconciliation.types';
import {
  InvestigationStatus,
  PaymentStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  ReconStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from './enums';

function bytes(buf: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

function num(v: Prisma.Decimal | number | null | undefined): number {
  if (v == null) return 0;
  return Number(v);
}

function dbCaseSubmissionStatus(value: SubmissionStatus): CaseSubmissionStatus {
  switch (value) {
    case SubmissionStatus.SUBMITTED:
      return CaseSubmissionStatus.Submitted;
    case SubmissionStatus.ACKNOWLEDGED:
      return CaseSubmissionStatus.Acknowledged;
    case SubmissionStatus.REJECTED:
      return CaseSubmissionStatus.Rejected;
    case SubmissionStatus.READY:
    case SubmissionStatus.VALIDATED:
      return CaseSubmissionStatus.Ready;
    default:
      return CaseSubmissionStatus.NotReady;
  }
}

function dbClaimSubmissionStatus(
  value: SubmissionStatus,
): ClaimSubmissionStatus {
  switch (value) {
    case SubmissionStatus.SUBMITTED:
      return ClaimSubmissionStatus.Submitted;
    case SubmissionStatus.ACKNOWLEDGED:
      return ClaimSubmissionStatus.Acknowledged;
    case SubmissionStatus.REJECTED:
      return ClaimSubmissionStatus.Rejected;
    default:
      return ClaimSubmissionStatus.Scrubbing;
  }
}

function dbCaseStatus(value: string): CaseStatus {
  switch (value.toUpperCase()) {
    case 'APPROVED':
      return CaseStatus.Approved;
    case 'OVERRIDDEN':
      return CaseStatus.Overridden;
    case 'ESCALATED':
      return CaseStatus.Escalated;
    default:
      return CaseStatus.Pending;
  }
}

export interface SpineResult {
  tenantId: string;
  payerId: string;
  payerCode: string;
  payerName: string;
  patientId: string;
  patientName: string;
  caseId: string;
  claimSubmissionId: string;
  serviceLines: ServiceLineReference[];
}

/**
 * Prisma persistence for remittance / reconciliation graphs.
 * Ensures the Case FK spine, then upserts remittance lines + recon rows.
 */
@Injectable()
export class ReconciliationRepository {
  private readonly logger = new Logger(ReconciliationRepository.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  canPersist(tenantId: string): boolean {
    return Boolean(this.prisma?.canPersist(tenantId));
  }

  private requirePrisma(): PrismaService {
    if (!this.prisma) {
      throw new Error('PrismaService is not available');
    }
    return this.prisma;
  }

  async withTenantDb<T>(
    tenantId: string,
    fn: (db: DbClient) => Promise<T>,
  ): Promise<T> {
    const prisma = this.requirePrisma();
    const store = tenantAls.getStore();
    if (store?.tx) return fn(store.tx);
    return prisma.runWithTenant({ tenantId }, async () => {
      const s = tenantAls.getStore();
      return fn(s?.tx ?? prisma.raw);
    });
  }

  async ensureSpine(
    tenantId: string,
    claimRef: string,
    payerCode: string,
    billedLines: Array<{ activityId: string; code: string; netAed: number }>,
  ): Promise<SpineResult> {
    return this.withTenantDb(tenantId, async (db) => {
      await db.tenant.upsert({
        where: { id: tenantId },
        create: {
          id: tenantId,
          name: 'Dev Tenant',
          slug: `tenant-${tenantId.slice(0, 8)}`,
        },
        update: {},
      });

      const payer = await db.payer.upsert({
        where: { payerCode },
        create: {
          id: uuidFromSeed(`payer:${payerCode}`),
          payerCode,
          name: payerCode === 'INS026' ? 'Daman Insurance' : payerCode,
        },
        update: {},
      });

      const systemUserId = uuidFromSeed(`user:system:${tenantId}`);
      await db.appUser.upsert({
        where: { cognitoSub: `system:${tenantId}` },
        create: {
          id: systemUserId,
          tenantId,
          cognitoSub: `system:${tenantId}`,
          email: `system@${tenantId.slice(0, 8)}.medexa.local`,
          displayName: 'System',
        },
        update: {},
      });

      const patientId = uuidFromSeed(`patient:${tenantId}:${claimRef}`);
      const seq =
        (parseInt(
          createHash('sha256').update(`${tenantId}:${claimRef}`).digest('hex').slice(0, 6),
          16,
        ) %
          9000000) +
        1000000;
      const eidSeed = `784-1990-${seq}-1`;
      const eidHash = hashValue(eidSeed);
      const patientName = 'Sara Al-Nuaimi';
      const existingPatient = await db.patient.findUnique({
        where: {
          uniq_patient_tenant_emirates_id_hash: {
            tenantId,
            emiratesIdHash: eidHash,
          },
        },
      });
      const resolvedPatientId = existingPatient?.id ?? patientId;
      if (!existingPatient) {
        await db.patient.create({
          data: {
            id: patientId,
            tenantId,
            emiratesIdEnc: bytes(encryptField(eidSeed)),
            emiratesIdHash: eidHash,
            mrn: `MRN-${claimRef.slice(0, 12)}`,
            fullNameEnc: bytes(encryptField(patientName)),
            source: 'HIS_INGEST',
          },
        });
      }

      const memberHash = hashValue(`member:${tenantId}:${claimRef}`);
      const coverageId = uuidFromSeed(`coverage:${tenantId}:${claimRef}`);
      const coverage = await db.coverage.upsert({
        where: {
          uniq_coverage_tenant_payer_member_hash: {
            tenantId,
            payerId: payer.id,
            memberIdHash: memberHash,
          },
        },
        create: {
          id: coverageId,
          tenantId,
          patientId: resolvedPatientId,
          payerId: payer.id,
          memberIdEnc: bytes(encryptField(`MEM-${claimRef}`)),
          memberIdHash: memberHash,
          status: 'ACTIVE',
        },
        update: {},
      });
      const resolvedCoverageId = coverage.id;

      const visitId = uuidFromSeed(`visit:${tenantId}:${claimRef}`);
      const now = new Date();
      await db.visit.upsert({
        where: { id: visitId },
        create: {
          id: visitId,
          tenantId,
          patientId: resolvedPatientId,
          facilityId: 'FAC-DEFAULT',
          department: 'OPD',
          visitType: 'OUTPATIENT',
          checkedInAt: now,
          checkedInById: systemUserId,
          coverageId: resolvedCoverageId,
        },
        update: {},
      });

      const encounterId = uuidFromSeed(`encounter:${tenantId}:${claimRef}`);
      await db.encounter.upsert({
        where: { id: encounterId },
        create: {
          id: encounterId,
          tenantId,
          patientId: resolvedPatientId,
          facilityId: 'FAC-DEFAULT',
          clinicianId: 'CLIN-DEFAULT',
          startAt: now,
          visitId,
        },
        update: {},
      });

      const noteId = uuidFromSeed(`note:${tenantId}:${claimRef}`);
      await db.consultationNote.upsert({
        where: { id: noteId },
        create: {
          id: noteId,
          tenantId,
          visitId,
          encounterId,
          status: 'SIGNED',
          signedAt: now,
        },
        update: {},
      });

      const caseId = uuidFromSeed(`case:${tenantId}:${claimRef}`);
      const caseRow = await db.case.upsert({
        where: {
          uniq_case_tenant_case_ref: { tenantId, caseRef: claimRef },
        },
        create: {
          id: caseId,
          tenantId,
          caseRef: claimRef,
          patientId: resolvedPatientId,
          coverageId: resolvedCoverageId,
          visitId,
          consultationNoteId: noteId,
          encounterId,
          payerId: payer.id,
          serviceSummary: `Recon spine for ${claimRef}`,
          riskLevel: 'LOW',
          readinessScore: 100,
          agentDecision: 'SUBMIT',
          agentExplanation: 'Auto-created for remittance ingest',
          slaMinutesRemaining: 1440,
          submissionStatus: CaseSubmissionStatus.Acknowledged,
          paymentStatus: PaymentStatus.NOT_DUE,
          status: CaseStatus.Pending,
        },
        update: {
          submissionStatus: CaseSubmissionStatus.Acknowledged,
        },
      });
      const resolvedCaseId = caseRow.id;

      const billedTotal = billedLines.reduce((s, l) => s + l.netAed, 0);
      const submissionRow = await db.claimSubmission.upsert({
        where: {
          uniq_claim_submission_tenant_claim_id: {
            tenantId,
            claimId: claimRef,
          },
        },
        create: {
          id: uuidFromSeed(`submission:${tenantId}:${claimRef}`),
          tenantId,
          caseId: resolvedCaseId,
          claimId: claimRef,
          payerId: payer.id,
          grossAed: billedTotal,
          netAed: billedTotal,
          status: ClaimSubmissionStatus.Acknowledged,
          acknowledgedAt: now,
        },
        update: {
          status: ClaimSubmissionStatus.Acknowledged,
          netAed: billedTotal,
          grossAed: billedTotal,
        },
      });
      const claimSubmissionId = submissionRow.id;

      const serviceLines: ServiceLineReference[] = [];
      for (const line of billedLines) {
        const code = line.code || 'UNKNOWN';
        await db.dictCpt.upsert({
          where: { code },
          create: { code, description: code, active: true },
          update: {},
        });
        const slineId = uuidFromSeed(
          `sline:${tenantId}:${claimRef}:${line.activityId}`,
        );
        await db.serviceLine.upsert({
          where: {
            uniq_service_line_case_activity_id: {
              caseId: resolvedCaseId,
              activityId: line.activityId,
            },
          },
          create: {
            id: slineId,
            tenantId,
            caseId: resolvedCaseId,
            activityId: line.activityId,
            code,
            description: code,
            netAed: line.netAed,
            requestedAmountAed: line.netAed,
            clinicianId: 'CLIN-DEFAULT',
          },
          update: {
            netAed: line.netAed,
            requestedAmountAed: line.netAed,
            code,
          },
        });
        serviceLines.push({
          id: slineId,
          caseId: resolvedCaseId,
          activityId: line.activityId,
          code,
          netAed: line.netAed,
        });
      }

      return {
        tenantId,
        payerId: payer.id,
        payerCode: payer.payerCode,
        payerName: payer.name,
        patientId: resolvedPatientId,
        patientName,
        caseId: resolvedCaseId,
        claimSubmissionId,
        serviceLines,
      };
    });
  }

  async ensureDenialCode(db: DbClient, code: string): Promise<void> {
    if (!code) return;
    await db.denialCode.upsert({
      where: { code },
      create: {
        code,
        description: code,
        family: 'CODE',
      },
      update: {},
    });
  }

  async hasTransactionReference(
    tenantId: string,
    transactionReference: string,
  ): Promise<boolean> {
    return this.withTenantDb(tenantId, async (db) => {
      const found = await db.remittance.findFirst({
        where: { tenantId, transactionReference },
        select: { id: true },
      });
      return Boolean(found);
    });
  }

  async saveIngestGraph(input: {
    tenantId: string;
    remittance: RemittanceEntity;
    reconciliation: ReconciliationEntity;
    exceptions: ReconExceptionEntity[];
    variance?: VarianceEntity | null;
    caseRef: CaseReference;
  }): Promise<void> {
    const { tenantId, remittance, reconciliation, exceptions, variance, caseRef } =
      input;
    await this.withTenantDb(tenantId, async (db) => {
      for (const line of remittance.lines ?? []) {
        if (line.denialCodeId) await this.ensureDenialCode(db, line.denialCodeId);
      }
      if (variance?.denialCodeId) {
        await this.ensureDenialCode(db, variance.denialCodeId);
      }

      await db.remittance.upsert({
        where: { id: remittance.id },
        create: {
          id: remittance.id,
          tenantId,
          claimSubmissionId: remittance.claimSubmissionId,
          paymentReference: remittance.paymentReference,
          transactionReference: remittance.transactionReference ?? null,
          idPayer: remittance.idPayer ?? null,
          dateSettlement: remittance.dateSettlement,
          xmlS3Key: remittance.xmlS3Key,
          receivedAt: remittance.receivedAt,
          parseStatus: remittance.parseStatus,
          parseError: remittance.parseError ?? null,
        },
        update: {
          parseStatus: remittance.parseStatus,
          parseError: remittance.parseError ?? null,
          idPayer: remittance.idPayer ?? null,
        },
      });

      for (const line of remittance.lines ?? []) {
        await db.remitLine.upsert({
          where: { id: line.id },
          create: {
            id: line.id,
            tenantId,
            remittanceId: remittance.id,
            activityId: line.activityId,
            code: line.code,
            netAed: line.netAed,
            paymentAmountAed: line.paymentAmountAed,
            varianceAed: line.varianceAed,
            denialCodeId: line.denialCodeId ?? null,
            status: line.status,
            serviceLineId: isUuid(line.serviceLineId) ? line.serviceLineId : null,
            adjustmentReason: line.adjustmentReason ?? null,
            createdAt: line.createdAt,
          },
          update: {
            netAed: line.netAed,
            paymentAmountAed: line.paymentAmountAed,
            varianceAed: line.varianceAed,
            denialCodeId: line.denialCodeId ?? null,
            status: line.status,
            serviceLineId: isUuid(line.serviceLineId) ? line.serviceLineId : null,
            adjustmentReason: line.adjustmentReason ?? null,
          },
        });
      }

      await db.reconciliation.upsert({
        where: { id: reconciliation.id },
        create: {
          id: reconciliation.id,
          tenantId,
          caseId: reconciliation.caseId,
          claimId: reconciliation.claimId,
          payerId: reconciliation.payerId,
          billedAed: reconciliation.billedAed,
          paidAed: reconciliation.paidAed,
          varianceAed: reconciliation.varianceAed,
          status: reconciliation.status,
          postedAt: reconciliation.postedAt ?? null,
          remittanceId: remittance.id,
          investigationStatus: reconciliation.investigationStatus,
        },
        update: {
          billedAed: reconciliation.billedAed,
          paidAed: reconciliation.paidAed,
          varianceAed: reconciliation.varianceAed,
          status: reconciliation.status,
          postedAt: reconciliation.postedAt ?? null,
          remittanceId: remittance.id,
          investigationStatus: reconciliation.investigationStatus,
        },
      });

      for (const ex of exceptions) {
        await db.reconException.upsert({
          where: { id: ex.id },
          create: {
            id: ex.id,
            tenantId,
            reconciliationId: reconciliation.id,
            kind: ex.kind,
            activityId: ex.activityId,
            serviceLineId: isUuid(ex.serviceLineId) ? ex.serviceLineId : null,
            remitLineId: isUuid(ex.remitLineId) ? ex.remitLineId : null,
            status: ex.status,
            resolutionKind: ex.resolutionKind ?? null,
            resolutionNotes: ex.resolutionNotes ?? null,
            resolvedById: isUuid(ex.resolvedById) ? ex.resolvedById : null,
            resolvedAt: ex.resolvedAt ?? null,
          },
          update: {
            status: ex.status,
            resolutionKind: ex.resolutionKind ?? null,
            resolutionNotes: ex.resolutionNotes ?? null,
            resolvedById: isUuid(ex.resolvedById) ? ex.resolvedById : null,
            resolvedAt: ex.resolvedAt ?? null,
          },
        });
      }

      if (variance) {
        await db.variance.upsert({
          where: { id: variance.id },
          create: {
            id: variance.id,
            tenantId,
            reconciliationId: reconciliation.id,
            remitLineId: isUuid(variance.remitLineId) ? variance.remitLineId : null,
            serviceLineId: isUuid(variance.serviceLineId)
              ? variance.serviceLineId
              : null,
            amountAed: variance.amountAed,
            denialCodeId: variance.denialCodeId ?? null,
            reason: variance.reason ?? null,
            reasonCode: variance.reasonCode,
            status: variance.status,
            ownerId: isUuid(variance.ownerId) ? variance.ownerId : null,
            dueAt: variance.dueAt ?? null,
            resolvedAed: variance.resolvedAed ?? null,
            resolvedAt: variance.resolvedAt ?? null,
            routedToAppeal: variance.routedToAppeal,
            // appealId is an Appeal FK UUID — in-memory appeal ids are not UUIDs
            appealId: isUuid(variance.appealId) ? variance.appealId : null,
          },
          update: {
            amountAed: variance.amountAed,
            denialCodeId: variance.denialCodeId ?? null,
            reason: variance.reason ?? null,
            reasonCode: variance.reasonCode,
            status: variance.status,
            dueAt: variance.dueAt ?? null,
            resolvedAed: variance.resolvedAed ?? null,
            resolvedAt: variance.resolvedAt ?? null,
            routedToAppeal: variance.routedToAppeal,
            appealId: isUuid(variance.appealId) ? variance.appealId : null,
          },
        });
      }

      await db.case.update({
        where: { id: caseRef.id },
        data: {
          paymentStatus: caseRef.paymentStatus,
          status: dbCaseStatus(caseRef.status),
          submissionStatus: dbCaseSubmissionStatus(caseRef.submissionStatus),
        },
      });
    });
  }

  async updateReconciliation(
    tenantId: string,
    recon: ReconciliationEntity,
  ): Promise<void> {
    await this.withTenantDb(tenantId, async (db) => {
      await db.reconciliation.update({
        where: { id: recon.id },
        data: {
          billedAed: recon.billedAed,
          paidAed: recon.paidAed,
          varianceAed: recon.varianceAed,
          status: recon.status,
          postedAt: recon.postedAt ?? null,
          investigationStatus: recon.investigationStatus,
        },
      });
    });
  }

  async updateCasePayment(
    tenantId: string,
    caseId: string,
    paymentStatus: PaymentStatus,
    status?: string,
  ): Promise<void> {
    await this.withTenantDb(tenantId, async (db) => {
      await db.case.update({
        where: { id: caseId },
        data: {
          paymentStatus,
          ...(status ? { status: dbCaseStatus(status) } : {}),
        },
      });
    });
  }

  async upsertVariance(tenantId: string, variance: VarianceEntity): Promise<void> {
    await this.withTenantDb(tenantId, async (db) => {
      if (variance.denialCodeId) {
        await this.ensureDenialCode(db, variance.denialCodeId);
      }
      await db.variance.upsert({
        where: { id: variance.id },
        create: {
          id: variance.id,
          tenantId,
          reconciliationId: variance.reconciliationId,
          remitLineId: isUuid(variance.remitLineId) ? variance.remitLineId : null,
          serviceLineId: isUuid(variance.serviceLineId)
            ? variance.serviceLineId
            : null,
          amountAed: variance.amountAed,
          denialCodeId: variance.denialCodeId ?? null,
          reason: variance.reason ?? null,
          reasonCode: variance.reasonCode,
          status: variance.status,
          ownerId: isUuid(variance.ownerId) ? variance.ownerId : null,
          dueAt: variance.dueAt ?? null,
          resolvedAed: variance.resolvedAed ?? null,
          resolvedAt: variance.resolvedAt ?? null,
          routedToAppeal: variance.routedToAppeal,
          appealId: isUuid(variance.appealId) ? variance.appealId : null,
        },
        update: {
          status: variance.status,
          resolvedAed: variance.resolvedAed ?? null,
          resolvedAt: variance.resolvedAt ?? null,
          routedToAppeal: variance.routedToAppeal,
          reason: variance.reason ?? null,
          reasonCode: variance.reasonCode,
          amountAed: variance.amountAed,
          denialCodeId: variance.denialCodeId ?? null,
          appealId: isUuid(variance.appealId) ? variance.appealId : null,
        },
      });
    });
  }

  async upsertException(
    tenantId: string,
    exception: ReconExceptionEntity,
  ): Promise<void> {
    await this.withTenantDb(tenantId, async (db) => {
      await db.reconException.upsert({
        where: { id: exception.id },
        create: {
          id: exception.id,
          tenantId,
          reconciliationId: exception.reconciliationId,
          kind: exception.kind,
          activityId: exception.activityId,
          serviceLineId: isUuid(exception.serviceLineId)
            ? exception.serviceLineId
            : null,
          remitLineId: isUuid(exception.remitLineId) ? exception.remitLineId : null,
          status: exception.status,
          resolutionKind: exception.resolutionKind ?? null,
          resolutionNotes: exception.resolutionNotes ?? null,
          resolvedById: isUuid(exception.resolvedById)
            ? exception.resolvedById
            : null,
          resolvedAt: exception.resolvedAt ?? null,
        },
        update: {
          status: exception.status,
          resolutionKind: exception.resolutionKind ?? null,
          resolutionNotes: exception.resolutionNotes ?? null,
          resolvedById: isUuid(exception.resolvedById)
            ? exception.resolvedById
            : null,
          resolvedAt: exception.resolvedAt ?? null,
        },
      });
    });
  }

  async listRemittances(tenantId: string): Promise<RemittanceEntity[]> {
    return this.withTenantDb(tenantId, async (db) => {
      const rows = await db.remittance.findMany({
        where: { tenantId, deletedAt: null },
        include: { lines: true },
        orderBy: { receivedAt: 'desc' },
      });
      return rows.map((r) => this.mapRemittance(r));
    });
  }

  async getRemittance(
    tenantId: string,
    id: string,
  ): Promise<RemittanceEntity | null> {
    return this.withTenantDb(tenantId, async (db) => {
      const r = await db.remittance.findFirst({
        where: { id, tenantId, deletedAt: null },
        include: { lines: true },
      });
      return r ? this.mapRemittance(r) : null;
    });
  }

  async findReconciliation(
    tenantId: string,
    caseId: string,
  ): Promise<{
    recon: ReconciliationEntity;
    remittance: RemittanceEntity | null;
    caseRef: CaseReference | null;
    variance: VarianceEntity | null;
    exceptions: ReconExceptionEntity[];
  } | null> {
    return this.withTenantDb(tenantId, async (db) => {
      const row = await db.reconciliation.findFirst({
        where: {
          tenantId,
          deletedAt: null,
          OR: [
            { caseId },
            { claimId: caseId },
            { id: caseId },
            { remittanceId: caseId },
          ],
        },
        orderBy: { createdAt: 'desc' },
        include: {
          remittance: { include: { lines: true } },
          variances: true,
          exceptions: true,
          case: {
            include: {
              patient: true,
              payer: true,
              serviceLines: true,
            },
          },
          payer: true,
        },
      });
      if (!row) return null;
      const remittance = row.remittance
        ? this.mapRemittance(row.remittance)
        : null;
      const recon = this.mapRecon(row, remittance);
      const caseRef = row.case
        ? this.mapCase(row.case, row.payer.payerCode)
        : null;
      const variance = row.variances[0]
        ? this.mapVariance(row.variances[0])
        : null;
      const exceptions = row.exceptions.map((e) => this.mapException(e));
      return { recon, remittance, caseRef, variance, exceptions };
    });
  }

  async loadWorklistContext(tenantId: string): Promise<{
    remittances: RemittanceEntity[];
    reconciliations: ReconciliationEntity[];
    cases: CaseReference[];
    variances: VarianceEntity[];
    exceptions: ReconExceptionEntity[];
  }> {
    return this.withTenantDb(tenantId, async (db) => {
      const remRows = await db.remittance.findMany({
        where: { tenantId, deletedAt: null },
        include: { lines: true },
        orderBy: { receivedAt: 'desc' },
      });
      const reconRows = await db.reconciliation.findMany({
        where: { tenantId, deletedAt: null },
        include: {
          case: { include: { patient: true, payer: true, serviceLines: true } },
          payer: true,
          variances: true,
          exceptions: true,
        },
      });
      const remittances = remRows.map((r) => this.mapRemittance(r));
      const reconciliations = reconRows.map((r) => this.mapRecon(r, null));
      const cases = reconRows
        .filter((r) => r.case)
        .map((r) => this.mapCase(r.case!, r.payer.payerCode));
      const variances = reconRows.flatMap((r) =>
        r.variances.map((v) => this.mapVariance(v)),
      );
      const exceptions = reconRows.flatMap((r) =>
        r.exceptions.map((e) => this.mapException(e)),
      );
      return { remittances, reconciliations, cases, variances, exceptions };
    });
  }

  private mapRemittance(r: {
    id: string;
    tenantId: string;
    claimSubmissionId: string;
    paymentReference: string;
    transactionReference: string | null;
    idPayer: string | null;
    dateSettlement: Date;
    xmlS3Key: string;
    receivedAt: Date;
    parseStatus: string;
    parseError: string | null;
    createdAt: Date;
    updatedAt: Date;
    lines?: Array<{
      id: string;
      tenantId: string;
      remittanceId: string;
      activityId: string;
      code: string;
      netAed: Prisma.Decimal;
      paymentAmountAed: Prisma.Decimal;
      varianceAed: Prisma.Decimal;
      denialCodeId: string | null;
      status: string;
      serviceLineId: string | null;
      adjustmentReason: string | null;
      createdAt: Date;
    }>;
  }): RemittanceEntity {
    return {
      id: r.id,
      tenantId: r.tenantId,
      claimSubmissionId: r.claimSubmissionId,
      paymentReference: r.paymentReference,
      transactionReference: r.transactionReference,
      idPayer: r.idPayer,
      dateSettlement: r.dateSettlement,
      xmlS3Key: r.xmlS3Key,
      receivedAt: r.receivedAt,
      parseStatus: r.parseStatus as RemittanceEntity['parseStatus'],
      parseError: r.parseError,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lines: (r.lines ?? []).map(
        (l): RemitLineEntity => ({
          id: l.id,
          tenantId: l.tenantId,
          remittanceId: l.remittanceId,
          activityId: l.activityId,
          code: l.code,
          netAed: num(l.netAed),
          paymentAmountAed: num(l.paymentAmountAed),
          varianceAed: num(l.varianceAed),
          denialCodeId: l.denialCodeId,
          status: l.status as RemitLineStatus,
          serviceLineId: l.serviceLineId,
          adjustmentReason: l.adjustmentReason,
          createdAt: l.createdAt,
        }),
      ),
    };
  }

  private mapRecon(
    r: {
      id: string;
      tenantId: string;
      caseId: string;
      claimId: string;
      payerId: string;
      billedAed: Prisma.Decimal;
      paidAed: Prisma.Decimal;
      varianceAed: Prisma.Decimal;
      status: string;
      postedAt: Date | null;
      remittanceId: string | null;
      investigationStatus: string;
      createdAt: Date;
      updatedAt: Date;
      payer?: { payerCode: string };
    },
    remittance: RemittanceEntity | null,
  ): ReconciliationEntity {
    return {
      id: r.id,
      tenantId: r.tenantId,
      caseId: r.caseId,
      claimId: r.claimId,
      payerId: r.payer?.payerCode ?? r.payerId,
      billedAed: num(r.billedAed),
      paidAed: num(r.paidAed),
      varianceAed: num(r.varianceAed),
      status: r.status as ReconStatus,
      postedAt: r.postedAt,
      remittanceId: r.remittanceId,
      investigationStatus: r.investigationStatus as InvestigationStatus,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      remittance,
    };
  }

  private mapCase(
    c: {
      id: string;
      caseRef: string;
      tenantId: string;
      payerId: string;
      paymentStatus: string;
      status: string;
      submissionStatus: string;
      patient?: { fullNameEnc: Buffer | Uint8Array } | null;
      serviceLines?: Array<{
        id: string;
        caseId: string | null;
        activityId: string;
        code: string;
        netAed: Prisma.Decimal;
      }>;
    },
    payerCode: string,
  ): CaseReference {
    let patientName = 'Sara Al-Nuaimi';
    if (c.patient?.fullNameEnc) {
      patientName = decryptField(c.patient.fullNameEnc) || patientName;
    }
    return {
      id: c.id,
      caseRef: c.caseRef,
      tenantId: c.tenantId,
      payerId: payerCode,
      patientName,
      payerName: payerCode === 'INS026' ? 'Daman Insurance' : payerCode,
      paymentStatus: c.paymentStatus as PaymentStatus,
      status: c.status,
      submissionStatus: c.submissionStatus as SubmissionStatus,
      serviceLines: (c.serviceLines ?? []).map((s) => ({
        id: s.id,
        caseId: s.caseId ?? c.id,
        activityId: s.activityId,
        code: s.code,
        netAed: num(s.netAed),
      })),
    };
  }

  private mapVariance(v: {
    id: string;
    tenantId: string;
    reconciliationId: string;
    remitLineId: string | null;
    serviceLineId: string | null;
    amountAed: Prisma.Decimal;
    denialCodeId: string | null;
    reason: string | null;
    reasonCode: string;
    status: string;
    ownerId: string | null;
    dueAt: Date | null;
    resolvedAed: Prisma.Decimal | null;
    resolvedAt: Date | null;
    routedToAppeal: boolean;
    appealId: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): VarianceEntity {
    return {
      id: v.id,
      tenantId: v.tenantId,
      reconciliationId: v.reconciliationId,
      remitLineId: v.remitLineId,
      serviceLineId: v.serviceLineId,
      amountAed: num(v.amountAed),
      denialCodeId: v.denialCodeId,
      reason: v.reason,
      reasonCode: v.reasonCode as VarianceReasonCode,
      status: v.status as VarianceStatus,
      ownerId: v.ownerId,
      dueAt: v.dueAt ?? undefined,
      resolvedAed: v.resolvedAed != null ? num(v.resolvedAed) : null,
      resolvedAt: v.resolvedAt,
      routedToAppeal: v.routedToAppeal,
      appealId: v.appealId ?? (v.routedToAppeal ? `appeal-${v.id}` : null),
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  private mapException(e: {
    id: string;
    tenantId: string;
    reconciliationId: string;
    kind: string;
    activityId: string;
    serviceLineId: string | null;
    remitLineId: string | null;
    status: string;
    resolutionKind: string | null;
    resolutionNotes: string | null;
    resolvedById: string | null;
    resolvedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): ReconExceptionEntity {
    return {
      id: e.id,
      tenantId: e.tenantId,
      reconciliationId: e.reconciliationId,
      kind: e.kind as ReconExceptionKind,
      activityId: e.activityId,
      serviceLineId: e.serviceLineId,
      remitLineId: e.remitLineId,
      status: e.status as ReconExceptionStatus,
      resolutionKind: (e.resolutionKind as ReconExceptionResolutionKind) ?? null,
      resolutionNotes: e.resolutionNotes,
      resolvedById: e.resolvedById,
      resolvedAt: e.resolvedAt,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  toSubmission(
    spine: SpineResult,
    claimRef: string,
  ): ClaimSubmissionReference {
    return {
      id: spine.claimSubmissionId,
      tenantId: spine.tenantId,
      caseId: spine.caseId,
      claimId: claimRef,
      payerId: spine.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };
  }

  toCaseRef(spine: SpineResult, claimRef: string): CaseReference {
    return {
      id: spine.caseId,
      caseRef: claimRef,
      tenantId: spine.tenantId,
      payerId: spine.payerId,
      patientName: spine.patientName,
      payerName: spine.payerName,
      paymentStatus: PaymentStatus.NOT_DUE,
      status: 'PENDING',
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      serviceLines: spine.serviceLines,
    };
  }
}
