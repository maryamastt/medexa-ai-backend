import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Principal } from '../../common/auth/principal';
import type { EligibilityPreauthHandoff } from '../../common/contracts/eligibility-preauth-handoff';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { ReviewDecisionDto } from './dto/review.dto';
import { serializeAuthorizationRequest } from './serializers/authorization-request.serializer';
import { AssessmentService } from './services/assessment.service';
import { formatETag } from './domain/concurrency';
import { completedOperation, operationIdFor } from './domain/operation-status';import { DecisionService } from './services/decision.service';
import { FhirPacketService } from './services/fhir-packet.service';
import { HandoffService } from './services/handoff.service';
import { NarrativeDraftService } from './services/narrative-draft.service';
import { PreauthAgent } from './services/preauth-agent';
import { PreauthActivityWorker } from './services/preauth-activity.worker';
import { PreauthReviewService } from './services/preauth-review.service';
import { PriorRequestXmlService } from './services/prior-request-xml.service';
import { ShadowGraduationService } from './services/shadow-graduation.service';
import { SubmissionService } from './services/submission.service';

@Injectable()
export class PreauthService {
  constructor(
    private readonly assessment: AssessmentService,
    private readonly narrative: NarrativeDraftService,
    private readonly fhirPacket: FhirPacketService,
    private readonly submission: SubmissionService,
    private readonly priorRequestXml: PriorRequestXmlService,
    private readonly shadowGraduation: ShadowGraduationService,
    private readonly decision: DecisionService,
    private readonly handoff: HandoffService,
    private readonly agent: PreauthAgent,
    private readonly activityWorker: PreauthActivityWorker,
    private readonly review: PreauthReviewService,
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
        'listByCase',
        'medicalNecessity',
        'documents',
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

  async assess(
    tenantId: string,
    serviceOrderId: string,
    actor?: string,
    /**
     * Carried through only to derive the operation id, so an idempotent replay
     * reports the same handle as the call it replays.
     */
    idempotencyKey?: string,
  ) {
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const startedAt = new Date();
    const operationId = operationIdFor({
      tenantId,
      serviceOrderId,
      command: 'preauth.assess',
      idempotencyKey,
    });
    const result = await this.assessment.assess({
      tenantId,
      serviceOrderId,
      actor,
    });
    const operation = completedOperation({ operationId, startedAt });

    if (result.dryRun) {
      return {
        dryRun: true,
        operation,
        serviceOrderId,
        merge: result.merge,
        score: result.score,
        /*
          The calibrated probability travels with the raw score, never instead of
          it. Omitting it here would have left the whole calibration path
          unreachable by any client — it is computed, persisted-adjacent and then
          dropped at the facade.
        */
        calibration: result.calibration,
        layers: result.layers,
        policy: result.policy,
        recommendation: result.recommendation,
      };
    }

    return {
      dryRun: false,
      operation,
      authorizationRequest: serializeAuthorizationRequest(
        result.authorizationRequest!,
      ),
      /** Validator for the next state transition — send as `If-Match`. */
      eTag: formatETag(result.authorizationRequest!.version),
      layers: result.layers,
      policy: {
        found: result.policy.found,
        requirement: result.policy.requirement,
        policyRef: result.policy.policyRef,
        condition: result.policy.condition,
      },
      merge: result.merge,
      score: result.score,
      calibration: result.calibration,
      documents: result.documents,
      recommendation: result.recommendation,
      event: result.event,
    };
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

  async getByOrder(tenantId: string, serviceOrderId: string) {
    const db = this.requireDb();
    if (!tenantId) throw new BadRequestException('x-tenant-id required');
    const row = await db.raw.authorizationRequest.findFirst({
      where: { serviceOrderId, tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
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
    return serializeAuthorizationRequest(row);
  }

  async medicalNecessity(tenantId: string, serviceOrderId: string) {
    const data = await this.getByOrder(tenantId, serviceOrderId);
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
    const data = await this.getByOrder(tenantId, serviceOrderId);
    return {
      serviceOrderId,
      documents: data.documents,
      missingDocuments: data.missingDocuments,
    };
  }

  async listByCase(tenantId: string, caseId: string) {
    const db = this.requireDb();
    if (!tenantId) throw new BadRequestException('x-tenant-id required');

    const caseRow = await db.raw.case.findFirst({
      where: { id: caseId, tenantId, deletedAt: null },
      select: { visitId: true },
    });
    if (!caseRow?.visitId) {
      throw new NotFoundException(`Case ${caseId} not found or has no visit`);
    }

    const orders = await db.raw.serviceOrder.findMany({
      where: { tenantId, visitId: caseRow.visitId, deletedAt: null },
      include: {
        authorizationRequests: {
          orderBy: { createdAt: 'desc' },
          take: 1,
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
        authorization: o.authorizationRequests[0]
          ? serializeAuthorizationRequest({
              ...o.authorizationRequests[0],
              serviceOrder: o,
            })
          : null,
      })),
    };
  }
}
