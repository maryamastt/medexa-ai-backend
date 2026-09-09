import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  buildEligibilityPreauthHandoff,
} from '../../common/contracts/eligibility-preauth-handoff';
import type { Principal } from '../../common/auth/principal';
import { Scope } from '../../common/auth/scopes';
import { RequireAnyScope, RequireScopes } from '../../common/decorators/authz.decorator';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import { ETagInterceptor } from './interceptors/etag.interceptor';
import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';
import { AssessPreauthDto } from './dto/assess.dto';
import { AttachDocumentDto } from './dto/attach-document.dto';
import { ActivityRunDto, AgentRunDto } from './dto/agent-run.dto';
import { EligibilityPreauthHandoffDto } from './dto/handoff.dto';
import { ReviewDecisionDto } from './dto/review.dto';
import { IngestDecisionDto, IngestDecisionXmlDto, SubmitPreauthDto } from './dto/submit.dto';
import { PreauthService } from './preauth.service';
import { actorOf } from './audit-actor';

/**
 * Pre-Auth HTTP surface — API Spec §5.6 / §5.10, WP-173 (order-scoped).
 *
 * Two audit findings shaped this file:
 *
 *   C2 — every handler used to read `@Headers('x-tenant-id')`, so the caller
 *        chose its own tenant. Tenancy and actor identity now come from
 *        `@CurrentPrincipal()`, which is populated only from a verified token.
 *        The header is accepted nowhere.
 *
 *   C5 — no handler declared authorization, and `PermissionGuard` defaulted to
 *        allow, leaving `submit` and `agent/run` open. Every route below now
 *        declares its scopes, and the guard denies anything undeclared.
 *
 * Scope granularity follows least privilege: reading an assessment, writing
 * one, approving it, and releasing it to a payer are four distinct authorities.
 */
@ApiTags('preauth')
@Controller('preauth')
@UseInterceptors(ETagInterceptor)
export class PreauthController {
  constructor(private readonly preauth: PreauthService) {}

  @Get('status')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Pre-Auth module readiness' })
  status() {
    return this.preauth.status();
  }

  @Get('queue')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: 'Pre-auth work queue (order-scoped authorizations)',
    description:
      'Cursor-paginated per API Spec §3.4. Page until `hasMore` is false, ' +
      'passing the `nextCursor` from the previous response; do not construct or ' +
      'decode the cursor. Omitting `limit` returns 25, and a value above 100 ' +
      'is rejected rather than clamped.',
  })
  @ApiQuery({ name: 'limit', required: false, description: 'Page size (default 25, max 100)' })
  @ApiQuery({ name: 'cursor', required: false, description: 'Opaque cursor from nextCursor' })
  @ApiQuery({ name: 'reviewStatus', required: false })
  @ApiQuery({ name: 'includeNeedsAssess', required: false })
  queue(
    @CurrentPrincipal() principal: Principal,
    @Query('reviewStatus') reviewStatus?: string,
    @Query('includeNeedsAssess') includeNeedsAssess?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.preauth.listQueue(principal.tenantId, {
      reviewStatus: reviewStatus?.trim() || undefined,
      includeNeedsAssess: includeNeedsAssess !== '0',
      limit,
      cursor: cursor?.trim() || undefined,
    });
  }

  @Get('operations/:operationId')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Poll pre-auth command operation status' })
  getOperation(
    @Param('operationId', ParseUUIDPipe) operationId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getOperation(principal.tenantId, operationId);
  }

  @Get('orders/:serviceOrderId/requirement')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Policy requirement preview for a service order (WP-62)' })
  requirement(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getRequirement(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Get AuthorizationRequest for a service order' })
  getByOrder(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getByOrder(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/history')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Append-only assessment history for audit replay' })
  history(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getHistory(principal.tenantId, serviceOrderId);
  }

  /**
   * The payer's decision — API Spec §5.6.
   *
   * This route previously served the WP-68 *draft*, which is the agent's own
   * recommendation and not a payer commitment. A client reading an `Approve`
   * draft from an address the contract reserves for the payer's answer would
   * conclude a service had been authorised when nothing had been transmitted —
   * and a released service is a cost already incurred. The draft moved to
   * `.../response/draft`; this address now 404s until a decision arrives.
   */
  @Get('orders/:serviceOrderId/response')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: "The payer's decision as a canonical ClaimResponse (WP-47)",
    description:
      '404 while the payer has not answered. For the drafted recommendation, ' +
      'read `.../response/draft`.',
  })
  claimResponse(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getClaimResponse(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/response/draft')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Draft FHIR ClaimResponse (WP-68) before payer decision' })
  claimResponseDraft(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getClaimResponseDraft(principal.tenantId, serviceOrderId);
  }

  /** Attach a document to close a gap — §5.6. Mirrors the canonical route. */
  @Post('orders/:serviceOrderId/documents')
  @RequireScopes(Scope.PREAUTH_WRITE)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(202)
  @ApiOperation({ summary: 'Attach a document to a named requirement, then re-assess' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  attachDocument(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: AttachDocumentDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.preauth.attachDocument(
      principal.tenantId,
      serviceOrderId,
      dto,
      actorOf(principal),
      idempotencyKey,
    );
  }

  @Post('orders/:serviceOrderId/assess')
  @RequireScopes(Scope.PREAUTH_WRITE)
  @UseInterceptors(IdempotencyInterceptor)
  /*
    202 + OperationStatus per API §3.10. Assessment runs off the HTTP thread;
    poll GET /preauth/operations/:id until phase SUCCEEDED.
  */
  @HttpCode(202)
  @ApiOperation({
    summary: 'Run deterministic pre-auth assessment (policy + 3 MN layers + docs)',
    description:
      'Returns 202 with QUEUED OperationStatus. Poll GET /preauth/operations/:id ' +
      'until SUCCEEDED. Idempotency-Key replays report the same operationId.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  assess(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
    @Body() dto?: AssessPreauthDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.preauth.assess(
      principal.tenantId,
      serviceOrderId,
      actorOf(principal),
      idempotencyKey,
      dto,
    );
  }

  @Post('orders/:serviceOrderId/draft-narrative')
  @RequireScopes(Scope.PREAUTH_WRITE)
  @ApiOperation({
    summary: 'Draft medical necessity narrative (tokenize → Bedrock; never decides)',
  })
  draftNarrative(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.draftNarrative(
      principal.tenantId,
      serviceOrderId,
      actorOf(principal),
    );
  }

  /**
   * Human-in-the-loop review (WP-69) — finding C4.
   *
   * Previously HITL was a boolean in the submit request body, so the caller
   * asserted its own approval. Approval is now a distinct, separately-scoped
   * transition that writes a review record; `submit` reads that record and
   * cannot be told the answer.
   */
  @Post('orders/:serviceOrderId/review')
  @RequireScopes(Scope.PREAUTH_APPROVE)
  @ApiOperation({ summary: 'Record human review decision (approve / override / escalate)' })
  @ApiHeader({
    name: 'If-Match',
    required: false,
    description:
      'Current assessment version (as returned in `eTag` / `version`). Optional for ' +
      'backward compatibility with existing callers; when supplied it is enforced, and ' +
      'a mismatch returns 409 VERSION_CONFLICT rather than overwriting another ' +
      "reviewer's decision.",
  })
  review(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.preauth.recordReview(principal, serviceOrderId, dto, ifMatch);
  }

  @Get('orders/:serviceOrderId/review')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Current review state and outstanding gate reasons' })
  reviewState(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.reviewState(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/prior-request-xml')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Preview official DHA PriorRequest XML (eAuthorization transport)' })
  previewPriorRequest(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.previewPriorRequest(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/fhir-claim')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Preview FHIR Claim use=preauthorization (WP-35/41)' })
  previewClaim(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.previewClaim(principal.tenantId, serviceOrderId);
  }

  /**
   * Releasing a packet to the payer. Held behind its own scope because it is
   * the only irreversible, outward-facing action in the module.
   */
  @Post('orders/:serviceOrderId/submit')
  @RequireAnyScope(Scope.SUBMISSION_SUBMIT, Scope.PREAUTH_SUBMIT)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Submit preauth packet (requires a recorded human approval)' })
  submit(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: SubmitPreauthDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.preauth.submit(
      principal.tenantId,
      serviceOrderId,
      actorOf(principal)
    );
  }

  @Post('orders/:serviceOrderId/decision')
  @RequireScopes(Scope.PREAUTH_DECISION_INGEST)
  @ApiOperation({ summary: 'Ingest payer ClaimResponse decision' })
  @ApiHeader({
    name: 'If-Match',
    required: false,
    description:
      'Current authorization-request version. Optional; enforced when supplied. The write ' +
      'is version-narrowed either way, so a concurrent ingest returns 409 rather than ' +
      'silently overwriting a different decision.',
  })
  decision(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: IngestDecisionDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.preauth.ingestDecision(
      principal.tenantId,
      serviceOrderId,
      dto,
      actorOf(principal),
      ifMatch,
    );
  }

  @Post('orders/:serviceOrderId/decision/xml')
  @RequireScopes(Scope.PREAUTH_DECISION_INGEST)
  @ApiOperation({ summary: 'Ingest payer PriorAuthorization XML response' })
  @ApiHeader({ name: 'If-Match', required: false })
  decisionXml(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: IngestDecisionXmlDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.preauth.ingestDecisionXml(
      principal.tenantId,
      serviceOrderId,
      dto.xml,
      actorOf(principal),
      ifMatch,
    );
  }

  @Post('shadow/replay')
  @RequireScopes(Scope.AGENT_RUN)
  @ApiOperation({ summary: 'Replay shadow comparisons against latest rules (CI harness)' })
  shadowReplay(
    @CurrentPrincipal() principal: Principal,
    @Query('limit') limit?: string,
  ) {
    const n = limit ? Number.parseInt(limit, 10) : 50;
    return this.preauth.replayShadow(principal.tenantId, Number.isFinite(n) ? n : 50);
  }

  @Get('graduation/:payer')
  @RequireScopes(Scope.AGENT_READ)
  @ApiOperation({ summary: 'Shadow graduation cell for preauth agent + payer' })
  graduation(
    @Param('payer') payer: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.graduationStatus(principal.tenantId, payer);
  }

  @Post('handoff')
  @RequireScopes(Scope.PREAUTH_WRITE)
  @ApiOperation({ summary: 'Accept Eligibility→PreAuth typed handoff and assess' })
  handoff(
    @Body() body: EligibilityPreauthHandoffDto,
    @CurrentPrincipal() principal: Principal,
  ) {
    if (body.tenantId !== principal.tenantId) {
      body.tenantId = principal.tenantId;
    }
    return this.preauth.acceptHandoff(
      buildEligibilityPreauthHandoff(body),
      actorOf(principal),
    );
  }

  /**
   * Agent loop. `AGENT_RUN` drives assessment and drafting; an autonomous
   * submission additionally requires `PREAUTH_SUBMIT`, checked inside the
   * agent's tool registry rather than here — see `agent-authority.ts`.
   */
  @Post('agent/run')
  @RequireScopes(Scope.AGENT_RUN)
  @ApiOperation({ summary: 'Run PreauthAgent tool loop (plan → validate → act)' })
  runAgent(
    @Body() body: AgentRunDto,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.runAgent({ 
      tenantId: principal.tenantId, 
      principalScopes: Array.from(principal.scopes),
      ...body 
    });
  }

  @Post('activities/run')
  @RequireScopes(Scope.AGENT_ACTIVITY)
  @ApiOperation({ summary: 'Step Functions activity worker entry (Nest as Activity)' })
  runActivity(
    @Body() body: ActivityRunDto,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.runActivity({ tenantId: principal.tenantId, ...body });
  }

  @Post('orders/:serviceOrderId/start-lifecycle')
  @RequireScopes(Scope.PREAUTH_WRITE)
  @ApiOperation({ summary: 'Start preauth Step Functions lifecycle (or stub)' })
  startLifecycle(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.startLifecycle(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/medical-necessity')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Three-layer medical necessity breakdown' })
  medicalNecessity(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.medicalNecessity(principal.tenantId, serviceOrderId);
  }

  @Get('orders/:serviceOrderId/documents')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Document requirements vs provided' })
  documents(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.documents(principal.tenantId, serviceOrderId);
  }

  @Get('cases/:caseId')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'List all order-level auth states for a case' })
  listByCase(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.listByCase(principal.tenantId, caseId);
  }
}


