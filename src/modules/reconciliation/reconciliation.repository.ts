import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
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
import {
  applyEraMetaToLines,
  eraMetaFromRemittance,
  type EraMetaStored,
} from './services/recon-agent-payload';
import type { ReconAgentOutput } from './contracts/recon-agent.contracts';

function bytes(buf: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

function num(v: Prisma.Decimal | number | null | undefined): number {
  if (v == null) return 0;
  return Number(v);
}

function dbCaseStatus(status: string): 'Pending' | 'Approved' | 'Overridden' | 'Escalated' {
  switch (status.toUpperCase()) {
    case 'APPROVED':
      return 'Approved';
    case 'OVERRIDDEN':
      return 'Overridden';
    case 'ESCALATED':
      return 'Escalated';
    default:
      return 'Pending';
  }
}

function dbCaseSubmission(
  status: string,
): 'NotReady' | 'Ready' | 'Submitted' | 'Acknowledged' | 'Rejected' {
  switch (status.toUpperCase()) {
    case 'READY':
    case 'VALIDATED':
      return 'Ready';
    case 'SUBMITTED':
      return 'Submitted';
    case 'ACKNOWLEDGED':
      return 'Acknowledged';
    case 'REJECTED':
      return 'Rejected';
    default:
      return 'NotReady';
  }
}

function dbClaimStatus(status: string): 'Scrubbing' | 'Submitted' | 'Acknowledged' | 'Rejected' {
  switch (status.toUpperCase()) {
    case 'SUBMITTED':
      return 'Submitted';
    case 'ACKNOWLEDGED':
      return 'Acknowledged';
    case 'REJECTED':
      return 'Rejected';
    default:
      return 'Scrubbing';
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

export interface GraduationCellRow {
  id: string;
  tenantId: string;
  agentId: string;
  payer: string;
  mode: string;
  accuracy: number;
  cases: number;
}

export interface DivergenceListRow {
  id: string;
  tenantId: string;
  caseId: string;
  claimId?: string;
  agent: string;
  payer: string;
  status: string;
  agentDecision: string;
  humanDecision: string;
  reasonCategory?: string | null;
  notes?: string | null;
  detectedAt: string;
  shadowComparisonId?: string;
  resolution?: {
    category: string;
    notes: string;
    resolvedAt: string;
    resolvedBy: string;
  } | null;
}

export interface LearningEventRow {
  id: string;
  tenantId: string;
  date: string;
  kind: string;
  title: string;
  detail: string;
  impact?: string | null;
  href?: string | null;
}

/**
 * Prisma persistence for remittance / reconciliation graphs.
 * Ensures the Case FK spine, then upserts remittance lines + recon rows.
 */
@Injectable()
export class ReconciliationRepository {
  private readonly logger = new Logger(ReconciliationRepository.name);

  /** In-memory Group L fallbacks when !canPersist (Jest / local Maps). */
  private readonly memCells = new Map<string, GraduationCellRow>();
  private readonly memShadows: Array<{
    id: string;
    tenantId: string;
    caseId: string;
    agentDecision: string;
    humanDecision: string;
    isDivergence: boolean;
    resolved: boolean;
    detectedAt: string;
  }> = [];
  private readonly memDivergences = new Map<string, DivergenceListRow>();
  private readonly memLearning: LearningEventRow[] = [];

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  canPersist(tenantId: string): boolean {
    return Boolean(this.prisma?.canPersist(tenantId));
  }

  /**
   * Load an existing ACKNOWLEDGED claim submission + case activities.
   * Agent input (docs/reconciliation_agent_input.json) is stripped from real rows — not invented.
   */
  async findAcknowledgedSpine(
    tenantId: string,
    claimRef: string,
  ): Promise<SpineResult | null> {
    if (!this.canPersist(tenantId)) return null;
    return this.withTenantDb(tenantId, async (db) => {
      const submission = await db.claimSubmission.findUnique({
        where: {
          uniq_claim_submission_tenant_claim_id: { tenantId, claimId: claimRef },
        },
        include: {
          case: {
            include: {
              payer: true,
              patient: true,
              serviceLines: true,
            },
          },
          payer: true,
        },
      });
      if (!submission || submission.status !== 'Acknowledged') return null;
      const caseRow = submission.case;
      if (!caseRow?.patientId) return null;

      let patientName = '—';
      try {
        if (caseRow.patient?.fullNameEnc) {
          patientName = decryptField(caseRow.patient.fullNameEnc) || '—';
        }
      } catch {
        patientName = '—';
      }

      const serviceLines: ServiceLineReference[] = (caseRow.serviceLines ?? []).map((sl) => ({
        id: sl.id,
        caseId: caseRow.id,
        activityId: sl.activityId,
        code: sl.code,
        netAed: num(sl.netAed),
      }));

      return {
        tenantId,
        payerId: submission.payerId,
        payerCode: submission.payer?.payerCode ?? caseRow.payer?.payerCode ?? 'UNKNOWN',
        payerName: submission.payer?.name ?? caseRow.payer?.name ?? '—',
        patientId: caseRow.patientId,
        patientName,
        caseId: caseRow.id,
        claimSubmissionId: submission.id,
        serviceLines,
      };
    });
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
      const patientName = '—';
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
          submissionStatus: dbCaseSubmission(SubmissionStatus.ACKNOWLEDGED),
          paymentStatus: PaymentStatus.NOT_DUE,
          status: dbCaseStatus('PENDING'),
        },
        update: {
          submissionStatus: dbCaseSubmission(SubmissionStatus.ACKNOWLEDGED),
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
          status: dbClaimStatus(SubmissionStatus.ACKNOWLEDGED),
          acknowledgedAt: now,
        },
        update: {
          status: dbClaimStatus(SubmissionStatus.ACKNOWLEDGED),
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

  /** mapRecon exposes payerCode on entity.payerId — Prisma FK needs UUID. */
  private async resolvePayerDbId(db: DbClient, payerIdOrCode: string): Promise<string> {
    if (isUuid(payerIdOrCode)) return payerIdOrCode;
    const payer = await db.payer.upsert({
      where: { payerCode: payerIdOrCode },
      create: {
        id: uuidFromSeed(`payer:${payerIdOrCode}`),
        payerCode: payerIdOrCode,
        name: payerIdOrCode === 'INS026' ? 'Daman Insurance' : payerIdOrCode,
      },
      update: {},
    });
    return payer.id;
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

  /**
   * P0: persist ERA on arrival (before agent run) so input is built from DB rows.
   * Stores doc era fields: paymentReference, dateSettlement, idPayer, lines, parseErrors + quantity/type/start in eraMeta.
   */
  async saveRemittanceArrival(
    tenantId: string,
    remittance: RemittanceEntity,
    parseErrors: string[] = [],
  ): Promise<RemittanceEntity> {
    const eraMeta = eraMetaFromRemittance(remittance, parseErrors);
    await this.withTenantDb(tenantId, async (db) => {
      for (const line of remittance.lines ?? []) {
        if (line.denialCodeId) await this.ensureDenialCode(db, line.denialCodeId);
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
          xmlS3Key: remittance.xmlS3Key || `era/${remittance.paymentReference}.json`,
          receivedAt: remittance.receivedAt,
          parseStatus: remittance.parseStatus,
          parseError:
            remittance.parseError ??
            (parseErrors.length ? parseErrors.join('\n') : null),
          eraMeta: eraMeta as object,
        },
        update: {
          parseStatus: remittance.parseStatus,
          parseError:
            remittance.parseError ??
            (parseErrors.length ? parseErrors.join('\n') : null),
          idPayer: remittance.idPayer ?? null,
          eraMeta: eraMeta as object,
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
    });
    const loaded = await this.getRemittance(tenantId, remittance.id);
    if (!loaded) {
      throw new Error(`Remittance ${remittance.id} missing after save`);
    }
    return loaded;
  }

  async saveIngestGraph(input: {
    tenantId: string;
    remittance: RemittanceEntity;
    reconciliation: ReconciliationEntity;
    exceptions: ReconExceptionEntity[];
    variance?: VarianceEntity | null;
    caseRef: CaseReference;
    agentOutput?: ReconAgentOutput | null;
  }): Promise<{ agentDecisionId: string | null }> {
    const { tenantId, remittance, reconciliation, exceptions, variance, caseRef, agentOutput } =
      input;
    let agentDecisionId: string | null = reconciliation.agentDecisionId ?? null;
    await this.withTenantDb(tenantId, async (db) => {
      for (const line of remittance.lines ?? []) {
        if (line.denialCodeId) await this.ensureDenialCode(db, line.denialCodeId);
      }
      if (variance?.denialCodeId) {
        await this.ensureDenialCode(db, variance.denialCodeId);
      }

      const eraMeta = remittance.eraMeta ?? eraMetaFromRemittance(remittance, []);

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
          xmlS3Key: remittance.xmlS3Key || `era/${remittance.paymentReference}.json`,
          receivedAt: remittance.receivedAt,
          parseStatus: remittance.parseStatus,
          parseError: remittance.parseError ?? null,
          eraMeta: eraMeta as object,
        },
        update: {
          parseStatus: remittance.parseStatus,
          parseError: remittance.parseError ?? null,
          idPayer: remittance.idPayer ?? null,
          eraMeta: eraMeta as object,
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

      const payerDbId = await this.resolvePayerDbId(db, reconciliation.payerId);

      if (agentOutput) {
        const decisionId = agentDecisionId && isUuid(agentDecisionId)
          ? agentDecisionId
          : uuidFromSeed(`recon-decision:${reconciliation.id}`);
        agentDecisionId = decisionId;
        await db.agentDecision.upsert({
          where: { id: decisionId },
          create: {
            id: decisionId,
            tenantId,
            caseId: isUuid(reconciliation.caseId) ? reconciliation.caseId : undefined,
            agent: 'reconciliation',
            decision: agentOutput.decision,
            explanation: agentOutput.explanation,
            ruleCited: agentOutput.citedRuleIds.join(',') || null,
            readinessScore: Math.round((agentOutput.confidence ?? 0) * 100),
            inputsRef: {
              recommendedAction: agentOutput.recommendedAction,
              citedRuleIds: agentOutput.citedRuleIds,
              confidence: agentOutput.confidence,
              rollup: agentOutput.rollup,
              // Full actions for Assist Accept replay (HLD Assist)
              actions: agentOutput.actions,
              humanReviewStatus: 'pending',
            } as Prisma.InputJsonValue,
          },
          update: {
            decision: agentOutput.decision,
            explanation: agentOutput.explanation,
            ruleCited: agentOutput.citedRuleIds.join(',') || null,
            readinessScore: Math.round((agentOutput.confidence ?? 0) * 100),
            inputsRef: {
              recommendedAction: agentOutput.recommendedAction,
              citedRuleIds: agentOutput.citedRuleIds,
              confidence: agentOutput.confidence,
              rollup: agentOutput.rollup,
              actions: agentOutput.actions,
              humanReviewStatus: 'pending',
            } as Prisma.InputJsonValue,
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
          payerId: payerDbId,
          billedAed: reconciliation.billedAed,
          paidAed: reconciliation.paidAed,
          varianceAed: reconciliation.varianceAed,
          status: reconciliation.status,
          postedAt: reconciliation.postedAt ?? null,
          remittanceId: remittance.id,
          agentDecisionId: agentDecisionId && isUuid(agentDecisionId) ? agentDecisionId : null,
          investigationStatus: reconciliation.investigationStatus,
        },
        update: {
          billedAed: reconciliation.billedAed,
          paidAed: reconciliation.paidAed,
          varianceAed: reconciliation.varianceAed,
          status: reconciliation.status,
          postedAt: reconciliation.postedAt ?? null,
          remittanceId: remittance.id,
          agentDecisionId: agentDecisionId && isUuid(agentDecisionId) ? agentDecisionId : null,
          investigationStatus: reconciliation.investigationStatus,
        },
      });

      for (const ex of exceptions) {
        const exDbId = isUuid(ex.id) ? ex.id : uuidFromSeed(`recon-ex:${reconciliation.id}:${ex.id}`);
        await db.reconException.upsert({
          where: { id: exDbId },
          create: {
            id: exDbId,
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
          status: dbCaseStatus(String(caseRef.status)),
          submissionStatus: dbCaseSubmission(String(caseRef.submissionStatus)),
        },
      });
    });
    return { agentDecisionId };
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
      await this.upsertVarianceOnDb(db, tenantId, variance);
    });
  }

  async upsertVarianceOnDb(
    db: DbClient,
    tenantId: string,
    variance: VarianceEntity,
  ): Promise<void> {
    if (variance.denialCodeId) {
      await this.ensureDenialCode(db, variance.denialCodeId);
    }
    // Ephemeral echo ids from ingestReconHandoff must not hit appeal_id FK.
    let appealId: string | null = null;
    if (isUuid(variance.appealId)) {
      const appeal = await db.appeal.findFirst({
        where: { id: variance.appealId },
        select: { id: true },
      });
      appealId = appeal?.id ?? null;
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
          appealId,
          createdBy: (variance.ownerDisplayName ?? '').slice(0, 128),
          updatedBy: (variance.ownerDisplayName ?? '').slice(0, 128),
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
          appealId,
          ...(variance.ownerDisplayName
            ? { createdBy: variance.ownerDisplayName.slice(0, 128), updatedBy: variance.ownerDisplayName.slice(0, 128) }
            : {}),
        },
      });
  }

  async upsertException(
    tenantId: string,
    exception: ReconExceptionEntity,
  ): Promise<void> {
    const exDbId = isUuid(exception.id)
      ? exception.id
      : uuidFromSeed(`recon-ex:${exception.reconciliationId}:${exception.id}`);
    await this.withTenantDb(tenantId, async (db) => {
      await db.reconException.upsert({
        where: { id: exDbId },
        create: {
          id: exDbId,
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
          agentDecision: true,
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
      const variance = row.variances?.[0]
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
          agentDecision: true,
        },
      });
      const remittances = remRows.map((r) => this.mapRemittance(r));
      const reconciliations = reconRows.map((r) => this.mapRecon(r, null));
      const cases = reconRows
        .filter((r) => r.case)
        .map((r) => this.mapCase(r.case!, r.payer.payerCode));
      const variances = reconRows.flatMap((r) =>
        (r.variances ?? []).map((v) => this.mapVariance(v)),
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
    eraMeta?: unknown;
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
    const eraMeta = (r.eraMeta ?? {}) as EraMetaStored;
    const baseLines = (r.lines ?? []).map(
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
    );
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
      eraMeta,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lines: applyEraMetaToLines(baseLines, eraMeta),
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
      agentDecisionId?: string | null;
      investigationStatus: string;
      createdAt: Date;
      updatedAt: Date;
      payer?: { payerCode: string };
      agentDecision?: {
        decision: string;
        explanation: string;
        ruleCited: string | null;
        readinessScore: number | null;
        inputsRef: unknown;
      } | null;
    },
    remittance: RemittanceEntity | null,
  ): ReconciliationEntity {
    const inputs = (r.agentDecision?.inputsRef ?? {}) as {
      recommendedAction?: string;
      citedRuleIds?: string[];
      actions?: ReconciliationEntity['pendingActions'];
      humanReviewStatus?: ReconciliationEntity['humanReviewStatus'];
      humanDecision?: string | null;
      overrideReason?: string | null;
    };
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
      agentDecisionId: r.agentDecisionId ?? null,
      investigationStatus: r.investigationStatus as InvestigationStatus,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      remittance,
      decision: r.agentDecision?.decision ?? null,
      explanation: r.agentDecision?.explanation ?? null,
      confidence:
        r.agentDecision?.readinessScore != null
          ? r.agentDecision.readinessScore / 100
          : null,
      recommendedAction: inputs.recommendedAction ?? null,
      citedRuleIds:
        inputs.citedRuleIds ??
        (r.agentDecision?.ruleCited
          ? r.agentDecision.ruleCited.split(',').filter(Boolean)
          : []),
      pendingActions: inputs.actions ?? null,
      humanReviewStatus: inputs.humanReviewStatus ?? 'pending',
      humanDecision: inputs.humanDecision ?? null,
      overrideReason: inputs.overrideReason ?? null,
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
      patient?: { fullNameEnc?: Buffer | Uint8Array | null } | null;
      serviceLines?: Array<{
        id: string;
        caseId: string | null;
        activityId: string;
        code: string;
        netAed: Prisma.Decimal;
      }> | null;
    },
    payerCode: string,
  ): CaseReference {
    let patientName = '—';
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
    createdBy: string;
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
      ownerDisplayName: v.createdBy || null,
      dueAt: v.dueAt ?? undefined,
      resolvedAed: v.resolvedAed != null ? num(v.resolvedAed) : null,
      resolvedAt: v.resolvedAt,
      routedToAppeal: v.routedToAppeal,
      appealId: v.appealId && isUuid(String(v.appealId)) ? v.appealId : null,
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

  /** Best-effort AgentDecision + learning feedback (Group L). */
  async saveAgentDecisionFeedback(
    tenantId: string,
    input: {
      caseId: string | null;
      claimId: string;
      payerId: string;
      decision: string;
      explanation: string;
      humanDecision: string;
      overrideReason: string;
      accepted: boolean;
      reasonCategory?: string;
      humanReviewStatus?: string;
      pendingActions?: unknown;
      agentDecisionId?: string | null;
    },
  ): Promise<void> {
    if (!this.canPersist(tenantId)) return;
    await this.withTenantDb(tenantId, async (db) => {
      try {
        const patchInputs = {
          claimId: input.claimId,
          humanDecision: input.humanDecision,
          accepted: input.accepted,
          overrideReason: input.overrideReason,
          reasonCategory: input.reasonCategory ?? null,
          humanReviewStatus: input.humanReviewStatus ?? null,
          actions: input.pendingActions ?? undefined,
        };
        if (input.agentDecisionId && isUuid(input.agentDecisionId)) {
          const existing = await db.agentDecision.findUnique({
            where: { id: input.agentDecisionId },
          });
          const prev =
            existing?.inputsRef && typeof existing.inputsRef === 'object'
              ? (existing.inputsRef as Record<string, unknown>)
              : {};
          await db.agentDecision.update({
            where: { id: input.agentDecisionId },
            data: {
              explanation:
                input.explanation +
                (input.overrideReason
                  ? ` | human: ${input.humanDecision} ${input.overrideReason}`
                  : ''),
              inputsRef: { ...prev, ...patchInputs },
            },
          });
        } else {
          await db.agentDecision.create({
            data: {
              tenantId,
              caseId: input.caseId ?? undefined,
              agent: 'reconciliation',
              decision: input.decision,
              explanation:
                input.explanation +
                (input.overrideReason
                  ? ` | human: ${input.humanDecision} ${input.overrideReason}`
                  : ''),
              inputsRef: patchInputs,
            },
          });
        }
      } catch {
        /* schema / FK may block in partial envs */
      }
      try {
        await db.learningEvent.create({
          data: {
            tenantId,
            date: new Date(),
            kind: input.accepted ? 'agreement' : 'divergence',
            title: input.accepted
              ? 'Reconciliation agent decision accepted'
              : 'Reconciliation agent decision rejected',
            detail: `claim=${input.claimId}; decision=${input.decision}; human=${input.humanDecision}; cat=${input.reasonCategory ?? ''}`,
            impact: input.accepted ? 'accuracy+' : 'divergence_open',
          },
        });
      } catch {
        /* optional */
      }
    });
  }

  async bumpGraduationAccuracy(
    tenantId: string,
    payerId: string,
    accuracy: number,
    cases: number,
  ): Promise<void> {
    await this.upsertGraduationCell(tenantId, {
      agentId: 'reconciliation',
      payer: payerId,
      mode: 'SHADOW',
      accuracy,
      cases,
      preserveMode: true,
    });
  }

  async createDivergenceRecord(
    tenantId: string,
    input: {
      caseId: string;
      payer: string;
      agentDecision: string;
      humanDecision: string;
      notes: string;
      reasonCategory?: string;
      createdBy: string;
    },
  ): Promise<void> {
    const shadow = await this.writeShadowComparison(tenantId, {
      caseId: input.caseId,
      agentDecision: input.agentDecision,
      humanDecision: input.humanDecision,
      isDivergence: true,
      resolved: false,
    });
    const id = randomUuidLike();
    const row: DivergenceListRow = {
      id,
      tenantId,
      caseId: input.caseId,
      agent: 'reconciliation',
      payer: input.payer,
      status: 'OPEN',
      agentDecision: input.agentDecision,
      humanDecision: input.humanDecision,
      reasonCategory: input.reasonCategory ?? null,
      notes: input.notes,
      detectedAt: new Date().toISOString(),
      shadowComparisonId: shadow?.id,
      resolution: null,
    };
    this.memDivergences.set(id, row);

    if (!this.canPersist(tenantId) || !shadow?.id || !isUuid(shadow.id)) {
      if (input.reasonCategory) {
        await this.createLearningEvent(tenantId, {
          kind: 'divergence',
          title: `Recon divergence: ${input.reasonCategory}`,
          detail: input.notes,
          impact: 'divergence_open',
        });
      }
      return;
    }

    await this.withTenantDb(tenantId, async (db) => {
      try {
        const created = await db.divergence.create({
          data: {
            tenantId,
            caseId: input.caseId,
            shadowComparisonId: shadow.id,
            agent: 'reconciliation',
            payer: input.payer,
            status: 'OPEN',
            detectedAt: new Date(),
            createdBy: input.createdBy,
            updatedBy: input.createdBy,
          },
        });
        row.id = created.id;
        this.memDivergences.set(created.id, row);
        this.memDivergences.delete(id);
        if (input.reasonCategory) {
          await this.createLearningEvent(tenantId, {
            kind: 'divergence',
            title: `Recon divergence: ${input.reasonCategory}`,
            detail: input.notes,
            impact: 'divergence_open',
          });
        }
      } catch {
        /* optional when case FK missing */
      }
    });
  }

  // --- Group L: graduation / shadow / divergence / learning ---

  async getGraduationCellMode(
    tenantId: string,
    agentId: string,
    payer: string,
  ): Promise<string | null> {
    const cell = await this.findGraduationCell(tenantId, agentId, payer);
    return cell?.mode ?? null;
  }

  async listGraduationCells(
    tenantId: string,
    agentId?: string,
  ): Promise<GraduationCellRow[]> {
    if (!this.canPersist(tenantId)) {
      return Array.from(this.memCells.values()).filter(
        (c) => c.tenantId === tenantId && (!agentId || c.agentId === agentId),
      );
    }
    return this.withTenantDb(tenantId, async (db) => {
      try {
        const rows = await db.graduationCell.findMany({
          where: { tenantId, ...(agentId ? { agentId } : {}) },
        });
        return rows.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          agentId: r.agentId,
          payer: r.payer,
          mode: r.mode,
          accuracy: num(r.accuracy),
          cases: r.cases,
        }));
      } catch {
        return Array.from(this.memCells.values()).filter(
          (c) => c.tenantId === tenantId && (!agentId || c.agentId === agentId),
        );
      }
    });
  }

  async findGraduationCell(
    tenantId: string,
    agentId: string,
    payer: string,
  ): Promise<GraduationCellRow | null> {
    const key = `${tenantId}:${agentId}:${payer}`;
    if (!this.canPersist(tenantId)) return this.memCells.get(key) ?? null;
    return this.withTenantDb(tenantId, async (db) => {
      try {
        const existing = await db.graduationCell.findFirst({
          where: { tenantId, agentId, payer },
        });
        if (!existing) return this.memCells.get(key) ?? null;
        const row: GraduationCellRow = {
          id: existing.id,
          tenantId: existing.tenantId,
          agentId: existing.agentId,
          payer: existing.payer,
          mode: existing.mode,
          accuracy: num(existing.accuracy),
          cases: existing.cases,
        };
        this.memCells.set(key, row);
        return row;
      } catch {
        return this.memCells.get(key) ?? null;
      }
    });
  }

  async getOrCreateGraduationCell(
    tenantId: string,
    agentId: string,
    payer: string,
  ): Promise<GraduationCellRow> {
    const existing = await this.findGraduationCell(tenantId, agentId, payer);
    if (existing) return existing;
    return this.upsertGraduationCell(tenantId, {
      agentId,
      payer,
      mode: 'SHADOW',
      accuracy: 0,
      cases: 0,
    });
  }

  async upsertGraduationCell(
    tenantId: string,
    input: {
      agentId: string;
      payer: string;
      mode: string;
      accuracy: number;
      cases: number;
      /** When true, keep existing mode if cell already present. */
      preserveMode?: boolean;
    },
  ): Promise<GraduationCellRow> {
    const key = `${tenantId}:${input.agentId}:${input.payer}`;
    const prev = this.memCells.get(key);
    const mode =
      input.preserveMode && prev ? prev.mode : input.mode;
    const row: GraduationCellRow = {
      id: prev?.id ?? randomUuidLike(),
      tenantId,
      agentId: input.agentId,
      payer: input.payer,
      mode,
      accuracy: input.accuracy,
      cases: input.cases,
    };
    this.memCells.set(key, row);

    if (!this.canPersist(tenantId)) return row;

    await this.withTenantDb(tenantId, async (db) => {
      try {
        const existing = await db.graduationCell.findFirst({
          where: {
            tenantId,
            agentId: input.agentId,
            payer: input.payer,
          },
        });
        if (existing) {
          const updated = await db.graduationCell.update({
            where: { id: existing.id },
            data: {
              accuracy: input.accuracy,
              cases: input.cases,
              ...(input.preserveMode ? {} : { mode: input.mode }),
            },
          });
          row.id = updated.id;
          row.mode = updated.mode;
        } else {
          const created = await db.graduationCell.create({
            data: {
              tenantId,
              agentId: input.agentId,
              payer: input.payer,
              mode: input.mode,
              accuracy: input.accuracy,
              cases: input.cases,
            },
          });
          row.id = created.id;
        }
        this.memCells.set(key, row);
      } catch {
        /* optional */
      }
    });
    return row;
  }

  async writeShadowComparison(
    tenantId: string,
    input: {
      caseId: string;
      agentDecision: string;
      humanDecision: string;
      isDivergence: boolean;
      resolved: boolean;
    },
  ): Promise<{ id: string } | null> {
    if (!isUuid(input.caseId)) return null;
    const memId = randomUuidLike();
    this.memShadows.push({
      id: memId,
      tenantId,
      caseId: input.caseId,
      agentDecision: input.agentDecision,
      humanDecision: input.humanDecision,
      isDivergence: input.isDivergence,
      resolved: input.resolved,
      detectedAt: new Date().toISOString(),
    });

    if (!this.canPersist(tenantId)) return { id: memId };

    return this.withTenantDb(tenantId, async (db) => {
      try {
        const created = await db.shadowComparison.create({
          data: {
            tenantId,
            caseId: input.caseId,
            humanDecision: input.humanDecision,
            agentDecision: input.agentDecision,
            isDivergence: input.isDivergence,
            resolved: input.resolved,
            detectedAt: new Date(),
          },
        });
        return { id: created.id };
      } catch {
        return { id: memId };
      }
    });
  }

  async listDivergences(
    tenantId: string,
    filter?: { agent?: string; status?: string },
  ): Promise<DivergenceListRow[]> {
    const mem = Array.from(this.memDivergences.values()).filter((d) => {
      if (d.tenantId !== tenantId) return false;
      if (filter?.agent && d.agent !== filter.agent) return false;
      if (filter?.status && d.status !== filter.status) return false;
      return true;
    });

    if (!this.canPersist(tenantId)) return mem;

    return this.withTenantDb(tenantId, async (db) => {
      try {
        const rows = await db.divergence.findMany({
          where: {
            tenantId,
            ...(filter?.agent ? { agent: filter.agent } : {}),
            ...(filter?.status ? { status: filter.status } : {}),
          },
          include: {
            shadowComparison: true,
            resolution: true,
            case: true,
          },
          orderBy: { detectedAt: 'desc' },
        });
        return rows.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          caseId: r.caseId,
          claimId: r.case?.caseRef,
          agent: r.agent,
          payer: r.payer,
          status: r.status,
          agentDecision: r.shadowComparison?.agentDecision ?? '',
          humanDecision: r.shadowComparison?.humanDecision ?? '',
          reasonCategory: r.resolution?.category ?? null,
          notes: r.resolution?.notes ?? null,
          detectedAt: r.detectedAt.toISOString(),
          shadowComparisonId: r.shadowComparisonId,
          resolution: r.resolution
            ? {
                category: r.resolution.category,
                notes: r.resolution.notes,
                resolvedAt: r.resolution.resolvedAt.toISOString(),
                resolvedBy: r.resolution.resolvedById,
              }
            : null,
        }));
      } catch {
        return mem;
      }
    });
  }

  async getDivergence(
    tenantId: string,
    id: string,
  ): Promise<DivergenceListRow | null> {
    const mem = this.memDivergences.get(id);
    if (mem && mem.tenantId === tenantId) return mem;
    if (!this.canPersist(tenantId)) return null;
    const list = await this.listDivergences(tenantId);
    return list.find((d) => d.id === id) ?? null;
  }

  async resolveDivergence(
    tenantId: string,
    id: string,
    input: { category: string; notes: string; resolvedBy: string },
  ): Promise<DivergenceListRow | null> {
    const existing = await this.getDivergence(tenantId, id);
    if (!existing) return null;

    const resolved: DivergenceListRow = {
      ...existing,
      status: 'RESOLVED',
      reasonCategory: input.category,
      notes: input.notes,
      resolution: {
        category: input.category,
        notes: input.notes,
        resolvedAt: new Date().toISOString(),
        resolvedBy: input.resolvedBy,
      },
    };
    this.memDivergences.set(id, resolved);

    if (!this.canPersist(tenantId)) return resolved;

    await this.withTenantDb(tenantId, async (db) => {
      try {
        await db.divergence.update({
          where: { id },
          data: { status: 'RESOLVED', updatedBy: input.resolvedBy },
        });
        if (existing.shadowComparisonId) {
          await db.shadowComparison.update({
            where: { id: existing.shadowComparisonId },
            data: { resolved: true },
          });
        }
        // DivergenceResolution.resolvedById requires AppUser UUID — skip when not UUID
        if (isUuid(input.resolvedBy)) {
          await db.divergenceResolution.create({
            data: {
              tenantId,
              divergenceId: id,
              category: input.category,
              notes: input.notes,
              rulesEngineChange:
                input.category === 'agent-gap' || input.category === 'new-payer-rule',
              resolvedById: input.resolvedBy,
            },
          });
        }
      } catch {
        /* FK / category seed may be missing — mem row still returned */
      }
    });
    return resolved;
  }

  async listLearningEvents(
    tenantId: string,
    limit = 50,
  ): Promise<LearningEventRow[]> {
    const mem = this.memLearning
      .filter((e) => e.tenantId === tenantId)
      .slice(-limit)
      .reverse();

    if (!this.canPersist(tenantId)) return mem;

    return this.withTenantDb(tenantId, async (db) => {
      try {
        const rows = await db.learningEvent.findMany({
          where: { tenantId },
          orderBy: { date: 'desc' },
          take: limit,
        });
        return rows.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          date: r.date.toISOString(),
          kind: r.kind,
          title: r.title,
          detail: r.detail,
          impact: r.impact,
          href: r.href,
        }));
      } catch {
        return mem;
      }
    });
  }

  async createLearningEvent(
    tenantId: string,
    input: {
      kind: string;
      title: string;
      detail: string;
      impact?: string;
      href?: string;
    },
  ): Promise<LearningEventRow> {
    const row: LearningEventRow = {
      id: randomUuidLike(),
      tenantId,
      date: new Date().toISOString(),
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      impact: input.impact ?? null,
      href: input.href ?? null,
    };
    this.memLearning.push(row);

    if (!this.canPersist(tenantId)) return row;

    await this.withTenantDb(tenantId, async (db) => {
      try {
        const created = await db.learningEvent.create({
          data: {
            tenantId,
            date: new Date(),
            kind: input.kind,
            title: input.title,
            detail: input.detail,
            impact: input.impact,
            href: input.href,
          },
        });
        row.id = created.id;
      } catch {
        /* optional */
      }
    });
    return row;
  }

  /** Tenant reconciliation.materialityToleranceAed from settings JSON (LLD WP-81). */
  async getTenantReconMateriality(tenantId: string): Promise<number | null> {
    if (!this.canPersist(tenantId)) return null;
    return this.withTenantDb(tenantId, async (db) => {
      try {
        const row = await db.tenant.findUnique({
          where: { id: tenantId },
          select: { settings: true },
        });
        if (!row?.settings || typeof row.settings !== 'object') return null;
        const settings = row.settings as Record<string, unknown>;
        const recon = settings.reconciliation as Record<string, unknown> | undefined;
        const raw =
          recon?.materialityToleranceAed ?? recon?.materiality_tolerance_aed;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
      } catch {
        return null;
      }
    });
  }

  /** Append recon-scoped audit row (WP-86 / variance audit pattern). */
  async appendReconAudit(
    tenantId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.canPersist(tenantId)) return;
    await this.withTenantDb(tenantId, async (db) => {
      try {
        await db.learningEvent.create({
          data: {
            tenantId,
            date: new Date(),
            kind: 'audit',
            title: String(payload.action ?? 'reconciliation_audit'),
            detail: JSON.stringify(payload),
            impact: String(payload.reconciliationId ?? payload.claimId ?? ''),
            href: payload.caseId ? `/reconciliation?case=${payload.caseId}` : '/reconciliation',
          },
        });
      } catch {
        /* optional schema */
      }
    });
  }

  /** Group L — record human outcome on latest shadow comparison for case. */
  async updateShadowComparisonOutcome(
    tenantId: string,
    caseId: string,
    actualOutcome: string,
  ): Promise<void> {
    if (!isUuid(caseId)) return;
    const mem = this.memShadows.filter(
      (s) => s.tenantId === tenantId && s.caseId === caseId,
    );
    if (mem.length) {
      mem[mem.length - 1]!.humanDecision = actualOutcome;
    }
    if (!this.canPersist(tenantId)) return;
    await this.withTenantDb(tenantId, async (db) => {
      try {
        const latest = await db.shadowComparison.findFirst({
          where: { tenantId, caseId },
          orderBy: { detectedAt: 'desc' },
        });
        if (!latest) return;
        await db.shadowComparison.update({
          where: { id: latest.id },
          data: { humanDecision: actualOutcome, resolved: true },
        });
      } catch {
        /* optional */
      }
    });
  }
}

function randomUuidLike(): string {
  try {
    return randomUUID();
  } catch {
    return uuidFromSeed(`recon-mem-${Date.now()}-${Math.random()}`);
  }
}
