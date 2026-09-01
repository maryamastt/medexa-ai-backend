import {
  BadRequestException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PreauthLifecycleStage } from '../../../common/enums';
import { tenantAls } from '../../../common/tenancy/tenant-context';
import { StepFunctionsClient } from '../../../infrastructure/orchestration/step-functions.client';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { AssessmentService } from './assessment.service';
import { DecisionService } from './decision.service';
import { FhirPacketService } from './fhir-packet.service';
import { NarrativeDraftService } from './narrative-draft.service';
import { PriorRequestXmlService } from './prior-request-xml.service';
import { SubmissionService } from './submission.service';

export type PreauthActivityName =
  | 'assess'
  | 'draftNarrative'
  | 'buildPacket'
  | 'submit'
  | 'ingestDecision';

export interface PreauthActivityInput {
  activity: PreauthActivityName;
  tenantId: string;
  serviceOrderId: string;
  actor?: string;
  taskToken?: string;
  /*
    No `hitlConfirmed` (finding C4). A Step Functions activity worker is a
    machine identity; letting it assert human approval in its own input is the
    same defect as letting an HTTP caller do it. The submit activity reads the
    persisted `preauth_review` row instead.
  */
  decisionXml?: string;
  payerDecision?: string;
  authorizationNumber?: string;
}

/**
 * Step Functions Activity worker — Nest executes one activity per invocation.
 * SFN owns the orchestration DAG; this class never invents payer decisions.
 */
@Injectable()
export class PreauthActivityWorker {
  constructor(
    private readonly sfn: StepFunctionsClient,
    private readonly assessment: AssessmentService,
    private readonly narrative: NarrativeDraftService,
    private readonly fhirPacket: FhirPacketService,
    private readonly priorRequestXml: PriorRequestXmlService,
    private readonly submission: SubmissionService,
    private readonly decision: DecisionService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Establish tenant context for the activity, then run it.
   *
   * ── Why this wrapper exists ────────────────────────────────────────────────
   * The services below now read through `PrismaService.db`, which fails closed
   * without an AsyncLocalStorage tenant store. On the HTTP path
   * `TenantContextInterceptor` provides that store; a Step Functions activity
   * has no request, no principal and no interceptor, so it must open its own
   * scope or every activity would 403 the moment RLS is enforced.
   *
   * The tenant is taken from the activity input, which is *not* a weakening of
   * finding C2: this input comes from the state machine's own execution payload,
   * written when the lifecycle was started by an authenticated caller, and the
   * only way to reach this method over HTTP is the activities route, which sits
   * behind the same guard chain and passes the verified tenant. When a store
   * already exists it is reused rather than replaced — nesting a second
   * transaction inside the request's would deadlock against its own connection.
   */
  async runActivity(input: PreauthActivityInput) {
    if (!input.tenantId || !input.serviceOrderId) {
      throw new BadRequestException('tenantId and serviceOrderId required');
    }
    const existing = tenantAls.getStore();
    if (existing?.tenantId === input.tenantId) return this.execute(input);
    return this.prisma.runWithTenant(
      { tenantId: input.tenantId, role: 'service' },
      () => this.execute(input),
    );
  }

  private async execute(input: PreauthActivityInput) {
    const actor = input.actor ?? 'sfn-worker';

    try {
      let output: Record<string, unknown>;
      switch (input.activity) {
        case 'assess':
          output = {
            stage: PreauthLifecycleStage.ASSESS,
            result: await this.assessment.assess({
              tenantId: input.tenantId,
              serviceOrderId: input.serviceOrderId,
              actor,
            }),
          };
          break;
        case 'draftNarrative':
          output = {
            stage: PreauthLifecycleStage.DRAFT_NARRATIVE,
            result: await this.narrative.draft({
              tenantId: input.tenantId,
              serviceOrderId: input.serviceOrderId,
              actor,
            }),
          };
          break;
        case 'buildPacket': {
          const fhir = await this.fhirPacket.build({
            tenantId: input.tenantId,
            serviceOrderId: input.serviceOrderId,
          });
          const xml = await this.priorRequestXml.buildFromOrder({
            tenantId: input.tenantId,
            serviceOrderId: input.serviceOrderId,
          });
          output = {
            stage: PreauthLifecycleStage.BUILD_PACKET,
            fhirValidation: fhir.validation,
            priorRequestId: xml.priorRequestId,
            priorRequestValid: xml.validation.valid,
          };
          break;
        }
        case 'submit':
          output = {
            stage: PreauthLifecycleStage.SUBMIT,
            result: await this.submission.submit({
              tenantId: input.tenantId,
              serviceOrderId: input.serviceOrderId,
              actor,
            }),
          };
          break;
        case 'ingestDecision':
          if (input.decisionXml) {
            output = {
              stage: PreauthLifecycleStage.INGEST_DECISION,
              result: await this.decision.ingestFromXml({
                tenantId: input.tenantId,
                serviceOrderId: input.serviceOrderId,
                xml: input.decisionXml,
                actor,
              }),
            };
          } else if (input.payerDecision) {
            output = {
              stage: PreauthLifecycleStage.INGEST_DECISION,
              result: await this.decision.ingest({
                tenantId: input.tenantId,
                serviceOrderId: input.serviceOrderId,
                payerDecision: input.payerDecision,
                authorizationNumber: input.authorizationNumber,
                actor,
              }),
            };
          } else {
            throw new UnprocessableEntityException(
              'decisionXml or payerDecision required',
            );
          }
          break;
        default:
          throw new UnprocessableEntityException(
            `Unknown activity: ${input.activity as string}`,
          );
      }

      if (input.taskToken) {
        await this.sfn.sendTaskSuccess(input.taskToken, output);
      }
      return { ok: true, ...output };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (input.taskToken) {
        await this.sfn.sendTaskFailure(input.taskToken, 'PreauthActivityFailed', message);
      }
      throw err;
    }
  }

  /** Kick off SFN (or stub) for an order — does not run activities inline. */
  startLifecycle(tenantId: string, serviceOrderId: string, extra: Record<string, unknown> = {}) {
    return this.sfn.startPreauthLifecycle(serviceOrderId, {
      tenantId,
      ...extra,
    });
  }
}
