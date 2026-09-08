import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Principal } from '../../common/auth/principal';
import type { EligibilityPreauthHandoff } from '../../common/contracts/eligibility-preauth-handoff';
import type { AssessPreauthDto } from './dto/assess.dto';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { tenantAls } from '../../common/tenancy/tenant-context';
import type { PrismaClient } from '@prisma/client';
import type { ReviewDecisionDto } from './dto/review.dto';
import { serializeAuthorizationRequest } from './serializers/authorization-request.serializer';
import { AssessmentService } from './services/assessment.service';
import { completedOperation, operationIdFor, queuedOperation } from './domain/operation-status';
import { DecisionService } from './services/decision.service';
import { FhirPacketService } from './services/fhir-packet.service';
import { HandoffService } from './services/handoff.service';
import { NarrativeDraftService } from './services/narrative-draft.service';
import { PreauthAgent } from './services/preauth-agent';
import { PreauthActivityWorker } from './services/preauth-activity.worker';
import { PreauthReviewService } from './services/preauth-review.service';
import { PriorRequestXmlService } from './services/prior-request-xml.service';
import { ShadowGraduationService } from './services/shadow-graduation.service';
import { ShadowReplayService } from './services/shadow-replay.service';
import { SubmissionService } from './services/submission.service';
import { ClinicalFactsService } from './services/clinical-facts.service';
import { PolicyLookupService } from './services/policy-lookup.service';
import { OperationRegistryService } from './services/operation-registry.service';
import { PreauthOperationService } from './services/preauth-operation.service';
import { AssessmentHistoryService } from './services/assessment-history.service';
import { ClaimResponseDraftService } from './services/claim-response-draft.service';
import {
  mapAssessAcceptedBody,
  mapAssessResult,
  mapDetailResponse,
  mapOperationPoll,
  mapQueueResponse,
} from './mappers/preauth-api.mapper';
import { reviewSlaForStatus } from './domain/review-sla';

@Injectable()
export class PreauthService {
  constructor(
    private readonly assessment: AssessmentService,
    private readonly narrative: NarrativeDraftService,
    private readonly fhirPacket: FhirPacketService,
    private readonly submission: SubmissionService,
    private readonly priorRequestXml: PriorRequestXmlService,
    private readonly shadowGraduation: ShadowGraduationService,
    private readonly shadowReplay: ShadowReplayService,
    private readonly decision: DecisionService,
    private readonly handoff: HandoffService,
    private readonly agent: PreauthAgent,
    private readonly activityWorker: PreauthActivityWorker,
    private readonly review: PreauthReviewService,
    private readonly clinicalFacts: ClinicalFactsService,
    private readonly policyLookup: PolicyLookupService,
    private readonly operations: OperationRegistryService,
    private readonly operationService: PreauthOperationService,
    private readonly history: AssessmentHistoryService,
    private readonly claimResponseDraft: ClaimResponseDraftService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  status() {
    return {
      module: 'preauth',
      status: 'ready',
      group: 'preauth',
      principles: [
        'deterministic_rules_decide',
        'claude_explains_drafts_only',
        'order_scoped_auth_wp173',
        'three_layer_medical_necessity',
        'hitl_before_submit',
        'shadow_before_autonomous',
        'rete_indexed_rules',
        'semantic_narrative_cache',
        'haiku_critic_reflection',
        'sfn_activity_workers',
      ],
      capabilities: [
        'assess',
        'draftNarrative',
        'previewPriorRequestXml',
        'ingestDecisionXml',
        'graduationStatus',
        'submit',
        'ingestDecision',
        'handoff',
        'agentRun',
        'sfnActivity',
        'startLifecycle',
        'getByOrder',
        'getRequirement',
        'listQueue',
        'listByCase',
        'medicalNecessity',
        'documents',
        'history',
        'claimResponse',
      ],
      phasesComplete: ['0', '1', '2', '3', '4', '5', '6', '7', '8-improvements'],
    };
  }

  private requireDb(): PrismaService {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    return this.prisma;
  }

  /**
   * Run a query through the tenant-scoped Prisma client (`db`), not `raw`.
   * Reuses the active ALS scope when the interceptor already bound the tenant.
   */
  private async withTenantScope<T>(
    tenantId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prisma = this.requireDb();
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const active = tenantAls.getStore();
    if (active?.tenantId === tenantId) {
      return fn();
    }
    return prisma.runWithTenant({ tenantId }, fn);
  }

  async assess(
    tenantId: string,
    serviceOrderId: string,
    actor?: string,
    /**
     * Carried through only to derive the operation id, so an idempotent replay
     * reports the same handle as the call it replays.
     */
    idempotencyKey?: string,
    options?: AssessPreauthDto,
  ) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const startedAt = new Date();
    const operationId = operationIdFor({
      tenantId,
      serviceOrderId,
      command: 'preauth.assess',
      idempotencyKey,
    });

    if (options?.dryRun) {
      const result = await this.assessment.assess({
        tenantId,
        serviceOrderId,
        actor,
        dryRun: true,
        factsOverride: options?.factsOverride,
      });
      const operation = completedOperation({ operationId, startedAt });
      return mapAssessAcceptedBody({
        operation,
        assessPayload: {
          dryRun: true,
          serviceOrderId,
          merge: result.merge,
          score: result.score,
          calibration: result.calibration,
          layers: result.layers,
          policy: result.policy,
          recommendation: result.recommendation,
        },
      });
    }

    const existing = await this.operationService.find(tenantId, operationId);
    if (existing) {
      if (existing.operation.phase === 'SUCCEEDED' && existing.result) {
        return mapAssessAcceptedBody({
          operation: existing.operation,
          assessPayload: existing.result,
        });
      }
      if (
        existing.operation.phase === 'QUEUED' ||
        existing.operation.phase === 'RUNNING'
      ) {
        return mapAssessAcceptedBody({
          operation: existing.operation,
          assessPayload: { pending: true, operationId },
        });
      }
      if (existing.operation.phase === 'FAILED') {
        return mapAssessAcceptedBody({
          operation: existing.operation,
          assessPayload: { error: existing.error },
        });
      }
    }

    await this.operationService.createQueued({
      tenantId,
      operationId,
      serviceOrderId,
      command: 'preauth.assess',
      idempotencyKey,
      startedAt,
    });

    setImmediate(() => {
      void this.runAssessJob({
        tenantId,
        serviceOrderId,
        operationId,
        startedAt,
        actor,
        options,
      });
    });

    return mapAssessAcceptedBody({
      operation: queuedOperation({
        operationId,
        startedAt,
        message: 'Assessment queued',
      }),
      assessPayload: { pending: true, operationId },
    });
  }

  private async runAssessJob(input: {
    tenantId: string;
    serviceOrderId: string;
    operationId: string;
    startedAt: Date;
    actor?: string;
    options?: AssessPreauthDto;
  }) {
    const run = async () => {
      await this.operationService.markRunning(
        input.tenantId,
        input.operationId,
        input.startedAt,
      );
      try {
        const result = await this.assessment.assess({
          tenantId: input.tenantId,
          serviceOrderId: input.serviceOrderId,
          actor: input.actor,
          dryRun: false,
          factsOverride: input.options?.factsOverride,
        });
        const ctx = await this.clinicalFacts.loadOrderContext(
          input.tenantId,
          input.serviceOrderId,
        );
        const mapped = mapAssessResult({
          operationId: input.operationId,
          serviceOrderId: input.serviceOrderId,
          authorizationRequest: result.authorizationRequest!,
          merge: result.merge,
          policy: result.policy,
          score: result.score,
          recommendation: result.recommendation,
          payerCode: ctx.payerCode ?? ctx.payerName ?? null,
          serviceCode: ctx.procedureCode,
          // Carried into `resultJson` alongside the rest of the result, which
          // is why this needs no schema change — see domain/stage-trace.ts.
          trace: result.trace,
        });
        await this.operationService.markSucceeded({
          tenantId: input.tenantId,
          operationId: input.operationId,
          startedAt: input.startedAt,
          result: mapped,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.operationService.markFailed({
          tenantId: input.tenantId,
          operationId: input.operationId,
          startedAt: input.startedAt,
          message,
          code: 'ASSESS_FAILED',
        });
      }
    };

    if (this.prisma?.enabled) {
      await this.prisma.runWithTenant({ tenantId: input.tenantId, role: 'service' }, run);
      return;
    }
    await run();
  }

  draftNarrative(tenantId: string, serviceOrderId: string, actor?: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.narrative.draft({ tenantId, serviceOrderId, actor });
  }

  async previewPriorRequest(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const result = await this.priorRequestXml.buildFromOrder({
      tenantId,
      serviceOrderId,
    });
    return {
      priorRequestId: result.priorRequestId,
      validation: result.validation,
      xml: result.xml,
    };
  }

  ingestDecisionXml(
    tenantId: string,
    serviceOrderId: string,
    xml: string,
    actor?: string,
    ifMatch?: string,
  ) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.decision.ingestFromXml({
      tenantId,
      serviceOrderId,
      xml,
      actor,
      ifMatch,
    });
  }

  async graduationStatus(tenantId: string, payer: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const cell = await this.shadowGraduation.getGraduation(tenantId, payer);
    return cell
      ? {
          payer,
          mode: cell.mode,
          accuracy: Number(cell.accuracy.toString()),
          cases: cell.cases,
        }
      : { payer, mode: 'SHADOW', accuracy: 0, cases: 0 };
  }

  replayShadow(tenantId: string, limit = 50) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.shadowReplay.replayHistoricalCases(tenantId, limit);
  }

  async previewClaim(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const packet = await this.fhirPacket.build({ tenantId, serviceOrderId });
    return {
      caseId: packet.caseId,
      validation: packet.validation,
      claim: packet.claim,
    };
  }

  submit(
    tenantId: string,
    serviceOrderId: string,
    actor?: string,
  ) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.submission.submit({
      tenantId,
      serviceOrderId,
      actor,
    });
  }

  /**
   * WP-69 human review (finding C4). Delegated rather than inlined: the review
   * transition owns optimistic concurrency and its own transaction, and this
   * class is a facade over the pre-auth services, not a home for logic.
   */
  recordReview(
    principal: Principal,
    serviceOrderId: string,
    dto: ReviewDecisionDto,
    ifMatch?: string,
  ) {
    return this.review.recordReview(principal, serviceOrderId, dto, ifMatch);
  }

  reviewState(tenantId: string, serviceOrderId: string) {
    return this.review.reviewState(tenantId, serviceOrderId);
  }

  ingestDecision(
    tenantId: string,
    serviceOrderId: string,
    body: {
      payerDecision: string;
      authorizationNumber?: string;
      fhirClaimresponseId?: string;
      expiresAt?: string;
    },
    actor?: string,
    ifMatch?: string,
  ) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.decision.ingest({
      tenantId,
      serviceOrderId,
      ...body,
      actor,
      ifMatch,
    });
  }

  acceptHandoff(handoff: EligibilityPreauthHandoff, actor?: string) {
    return this.handoff.accept(handoff, actor);
  }

  runAgent(input: Record<string, unknown>) {
    return this.agent.run(input);
  }

  runActivity(body: {
    activity: string;
    tenantId: string;
    serviceOrderId: string;
    actor?: string;
    taskToken?: string;
    decisionXml?: string;
    payerDecision?: string;
    authorizationNumber?: string;
  }) {
    return this.activityWorker.runActivity({
      ...body,
      activity: body.activity as
        | 'assess'
        | 'draftNarrative'
        | 'buildPacket'
        | 'submit'
        | 'ingestDecision',
    });
  }

  startLifecycle(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.activityWorker.startLifecycle(tenantId, serviceOrderId);
  }

  async getRequirement(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const ctx = await this.clinicalFacts.loadOrderContext(tenantId, serviceOrderId);
    const policy = await this.policyLookup.lookup(
      ctx.payerCode ?? ctx.payerName,
      ctx.procedureCode,
    );
    return {
      orderId: serviceOrderId,
      requirement: policy.requirement,
      policyRef: policy.policyRef ?? null,
      requiredDocs: policy.requiredDocs ?? [],
      reason: policy.found
        ? 'PriorAuthPolicy matched for payer and service code'
        : 'No active PriorAuthPolicy row — assess will yield UnableToDetermine',
      payerCode: ctx.payerCode,
      serviceCode: ctx.procedureCode,
    };
  }

  async listQueue(
    tenantId: string,
    opts: { reviewStatus?: string; includeNeedsAssess?: boolean } = {},
  ) {
    return this.withTenantScope(tenantId, async () => {
      const prisma = this.requireDb();
      const db = prisma.db as PrismaClient;
      const orders = await db.serviceOrder.findMany({
        where: { tenantId, deletedAt: null },
        include: {
          authorizationRequest: true,
          visit: {
            include: {
              patient: true,
              coverage: { include: { payer: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      });

      const items = orders
        .filter((order) => {
          const auth = Array.isArray(order.authorizationRequest)
            ? order.authorizationRequest[0]
            : order.authorizationRequest;
          if (!opts.includeNeedsAssess && !auth) return false;
          if (
            opts.reviewStatus &&
            auth &&
            auth.reviewStatus !== opts.reviewStatus
          ) {
            return false;
          }
          return true;
        })
        .map((order) => {
          const auth = Array.isArray(order.authorizationRequest)
            ? order.authorizationRequest[0]
            : order.authorizationRequest;
          const payerCode =
            order.visit?.coverage?.payer?.payerCode ??
            order.visit?.coverage?.payer?.name ??
            null;
          const sla = reviewSlaForStatus({
            reviewStatus: auth?.reviewStatus ?? 'Pending',
            startedAt: auth?.createdAt ?? null,
          });
          return {
            orderId: order.id,
            authorizationRequestId: auth?.id ?? null,
            patientLabel:
              order.visit?.patient?.fullName ??
              order.visit?.patient?.mrn ??
              'Unknown patient',
            serviceCode: order.code,
            serviceLabel: order.description ?? order.code,
            payerCode,
            requirement: auth?.requirement ?? order.authRequirement,
            recommendation: null,
            reviewStatus: auth?.reviewStatus ?? 'Pending',
            submissionStatus: auth?.submissionStatus ?? 'NotReady',
            payerDecision: auth?.payerDecision ?? 'Pending',
            releaseState: order.releaseState,
            approvalLikelihood: auth?.approvalLikelihood ?? null,
            missingDocuments: auth?.missingDocuments ?? [],
            updatedAt: (auth?.updatedAt ?? order.updatedAt).toISOString(),
            slaStartedAt: auth?.createdAt?.toISOString() ?? null,
            slaDueAt: sla?.dueAt ?? null,
            slaBreached: sla?.breached ?? false,
            nearSlaBreach: sla?.nearBreach ?? false,
            slaMinutesRemaining: sla?.minutesRemaining ?? null,
          };
        });

      return mapQueueResponse(items);
    });
  }

  async getOperation(tenantId: string, operationId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const stored = await this.operations.get(tenantId, operationId);
    if (!stored) {
      throw new NotFoundException(`Operation ${operationId} not found`);
    }
    return mapOperationPoll({
      operation: stored.operation,
      result: stored.result,
      error: stored.error,
    });
  }

  async getHistory(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.withTenantScope(tenantId, () =>
      this.history.replayFold(tenantId, serviceOrderId),
    );
  }

  getClaimResponse(tenantId: string, serviceOrderId: string) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    return this.claimResponseDraft.build(tenantId, serviceOrderId);
  }

  async getByOrder(tenantId: string, serviceOrderId: string) {
    const row = await this.getAuthorizationRow(tenantId, serviceOrderId);
    return mapDetailResponse(serializeAuthorizationRequest(row));
  }

  private async getAuthorizationRow(tenantId: string, serviceOrderId: string) {
    return this.withTenantScope(tenantId, async () => {
      const prisma = this.requireDb();
      const db = prisma.db as PrismaClient;
      const row = await db.authorizationRequest.findFirst({
        where: { serviceOrderId, tenantId, deletedAt: null },
        include: {
          documentRequirements: { where: { deletedAt: null } },
          ruleLayerResults: { where: { deletedAt: null } },
          serviceOrder: true,
        },
      });
      if (!row) {
        throw new NotFoundException(
          `AuthorizationRequest for order ${serviceOrderId} not found`,
        );
      }
      return row;
    });
  }

  async medicalNecessity(tenantId: string, serviceOrderId: string) {
    const row = await this.getAuthorizationRow(tenantId, serviceOrderId);
    const data = serializeAuthorizationRequest(row);
    return {
      serviceOrderId,
      requirement: data.requirement,
      layers: data.medicalNecessity.layers,
      approvalLikelihood: data.approvalLikelihood,
      topFactors: data.topFactors,
      necessityNarrative: data.necessityNarrative,
    };
  }

  async documents(tenantId: string, serviceOrderId: string) {
    const row = await this.getAuthorizationRow(tenantId, serviceOrderId);
    const data = serializeAuthorizationRequest(row);
    return {
      serviceOrderId,
      documents: data.documents,
      missingDocuments: data.missingDocuments,
    };
  }

  async listByCase(tenantId: string, caseId: string) {
    return this.withTenantScope(tenantId, async () => {
      const prisma = this.requireDb();
      const db = prisma.db as PrismaClient;

      const caseRow = await db.case.findFirst({
        where: { id: caseId, tenantId, deletedAt: null },
        select: { visitId: true },
      });
      if (!caseRow?.visitId) {
        throw new NotFoundException(`Case ${caseId} not found or has no visit`);
      }

      const orders = await db.serviceOrder.findMany({
        where: { tenantId, visitId: caseRow.visitId, deletedAt: null },
        include: {
          authorizationRequest: {
            include: {
              documentRequirements: { where: { deletedAt: null } },
              ruleLayerResults: { where: { deletedAt: null } },
            },
          },
        },
        orderBy: { orderedAt: 'asc' },
      });

      return {
        caseId,
        visitId: caseRow.visitId,
        orders: orders.map((o) => ({
          serviceOrderId: o.id,
          code: o.code,
          description: o.description,
          authRequirement: o.authRequirement,
          releaseState: o.releaseState,
          authorization: (() => {
            const auth = Array.isArray(o.authorizationRequest)
              ? o.authorizationRequest[0]
              : o.authorizationRequest;
            return auth
              ? serializeAuthorizationRequest({
                  ...auth,
                  serviceOrder: o,
                })
              : null;
          })(),
        })),
      };
    });
  }
}
