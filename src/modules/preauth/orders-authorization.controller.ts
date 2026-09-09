import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  HttpException,
  HttpStatus,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireAnyScope, RequireScopes } from '../../common/decorators/authz.decorator';
import { Scope } from '../../common/auth/scopes';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import type { Principal } from '../../common/auth/principal';
import { AssessPreauthDto } from './dto/assess.dto';
import { AttachDocumentDto } from './dto/attach-document.dto';
import { ReviewDecisionDto } from './dto/review.dto';
import { SubmitPreauthDto } from './dto/submit.dto';
import { ETagInterceptor } from './interceptors/etag.interceptor';
import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';
import { PreauthService } from './preauth.service';
import { actorOf } from './audit-actor';
import { PreconditionRequiredError } from './domain/concurrency';

/**
 * Orders Authorization controller — the spec-canonical pre-auth HTTP surface.
 *
 * ── Architecture note (API Spec §5.6 / §5.10) ──────────────────────────────
 * The Medexa specification places pre-authorization operations under
 * `/orders/{orderId}/authorization/...`, addressed to the **service order**
 * rather than the case: WP-173 makes the order the subject of the
 * determination, and WP-171 means the case does not yet exist while this block
 * runs. This controller implements those routes verbatim.
 *
 * `PreauthController` preserves the older `/preauth/...` paths as an alias.
 * Neither surface is scheduled for removal, and both delegate to the same
 * `PreauthService`, so there is exactly one implementation and no chance of the
 * two drifting. These routes are the contract; those are the alias.
 *
 * ── Where the two surfaces deliberately differ ─────────────────────────────
 * Three conformance requirements are enforced *here and not on the alias*, and
 * the split is intentional rather than an oversight:
 *
 *   · **`If-Match` is required** on review (§3.7: review-gated actions must send
 *     it; omitting returns 428). The live frontend reviews without the header
 *     today, so requiring it on the alias would 428 every review in the product
 *     on deploy — stalling the human-in-the-loop gate the SOW says must never be
 *     blocked, in the name of a rule about not losing decisions.
 *   · **`submission:submit`** is accepted on submit, alongside the older
 *     `preauth:submit` (see `Scope.SUBMISSION_SUBMIT`).
 *   · **`.../response` is the payer's decision**, 404 until one arrives. The
 *     agent's own draft moved to `.../response/draft`.
 *
 * Both surfaces share the same compare-and-swap on `version`, so no write can be
 * lost on either. The header governs whether the loser of a race is *told*.
 */
@ApiTags('preauth')
@Controller('orders/:serviceOrderId/authorization')
@UseInterceptors(ETagInterceptor)
export class OrdersAuthorizationController {
  constructor(private readonly preauth: PreauthService) {}

  @Get('requirement')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: 'Is authorization required for this service? (WP-62)',
    description:
      'Pure policy-table read: payer-specific override first, then the ' +
      'payer-agnostic default. No medical judgement at this step. A service ' +
      'with no row resolves to UnableToDetermine and routes to a human.',
  })
  requirement(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getRequirement(principal.tenantId, serviceOrderId);
  }

  @Get()
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: 'The assessment and its decision — what the reviewer acts on',
    description:
      'Returns the full §5.6 AuthorizationRequest: status, the three rule ' +
      'layers with their fired rules, the necessity narrative, the ' +
      'approval-likelihood with its top factors, the named missing documents, ' +
      'the SLA state and the row version. The ETag header carries that version ' +
      'for the If-Match cycle (§3.7).',
  })
  get(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getByOrder(principal.tenantId, serviceOrderId);
  }

  @Get('response')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: "The payer's decision as a canonical ClaimResponse (WP-47)",
    description:
      '404 NOT_FOUND while no response has been received — the case is still ' +
      "awaiting the payer. For the agent's own drafted recommendation before " +
      'submission (WP-68), read `.../response/draft`.',
  })
  response(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getClaimResponse(principal.tenantId, serviceOrderId);
  }

  @Get('response/draft')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: 'The drafted FHIR ClaimResponse (WP-68), before any payer decision',
    description:
      'What the agent recommends. Never a payer commitment: the draft is not ' +
      'actioned until a human decides, and nothing has been transmitted.',
  })
  responseDraft(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getClaimResponseDraft(principal.tenantId, serviceOrderId);
  }

  @Post('assess')
  @RequireScopes(Scope.PREAUTH_RUN)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(202)
  @ApiOperation({
    summary: 'Run the assessment: three rule layers, scoring, missing documents',
    description:
      'Returns 202 with an OperationStatus (§3.10); poll the operation until ' +
      'SUCCEEDED. If the AI layer is unavailable the rule layers still ' +
      'evaluate and the assessment returns without the narrative, flagged ' +
      'narrativeUnavailable — the decision does not depend on the model.',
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

  /**
   * Link an uploaded document to a named requirement — §5.6, sixth operation.
   *
   * This closes the loop WP-67 opens. The agent names exactly which documents
   * would move a borderline request toward approval; without this route a
   * reviewer could read that list and do nothing about it through the API, so
   * the readiness score was observable but not improvable.
   */
  @Post('documents')
  @RequireScopes(Scope.PREAUTH_RUN)
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(202)
  @ApiOperation({
    summary: 'Attach a document to close a documentation gap',
    description:
      'Links an uploaded document to the requirement it satisfies, by the ' +
      "requirement's name as returned in missingDocuments, then re-assesses so " +
      'the likelihood and the missing list are recomputed from the rules ' +
      'rather than adjusted arithmetically.',
  })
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

  /**
   * The human gate (WP-132–134), order-scoped per WP-173.
   *
   * §5.4 addresses approve / override / escalate to the *case*. That wording
   * predates Group R: while the pre-auth block runs there is no case to address
   * — WP-171 creates it later, at signature. The action, its scopes and its
   * concurrency rules are the specification's; only the subject is corrected.
   */
  @Post('review')
  @RequireScopes(Scope.PREAUTH_APPROVE)
  @ApiOperation({
    summary: 'Record a human review decision (approve / override / escalate)',
    description:
      'If-Match is required (§3.7) — two reviewers must never silently ' +
      'overwrite each other. An Override must carry one of the eight ' +
      'resolution categories.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The version from the ETag of a prior read. 428 when absent.',
  })
  review(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('if-match') ifMatch?: string,
  ) {
    /*
      Asserted at the edge rather than in the service, because it is a property
      of *this surface*, not of the operation: the alias route runs the same
      service method without the requirement. Raising it here keeps that
      difference visible in the controller a reader is looking at.
    */
    if (!ifMatch?.trim() && dto.expectedVersion == null) {
      throw new PreconditionRequiredException('the pre-auth review gate');
    }
    return this.preauth.recordReview(principal, serviceOrderId, dto, ifMatch);
  }

  @Get('review')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({ summary: 'Current review state and outstanding gate reasons' })
  reviewState(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.reviewState(principal.tenantId, serviceOrderId);
  }

  @Get('history')
  @RequireScopes(Scope.PREAUTH_READ)
  @ApiOperation({
    summary: 'Append-only assessment history for audit replay',
    description:
      'Every assessment version, so a determination can be replayed as of the ' +
      'service date (HLD §7 reproducibility).',
  })
  history(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getHistory(principal.tenantId, serviceOrderId);
  }

  @Post('submit')
  @RequireAnyScope(Scope.SUBMISSION_SUBMIT, Scope.PREAUTH_SUBMIT)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({
    summary: 'Submit the Prior.Request to DHPO',
    description:
      'Requires a recorded human approval — there is no auto-submit path. ' +
      'Accepts submission:submit (the specification name) or the older ' +
      'preauth:submit.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  submit(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @Body() dto: SubmitPreauthDto,
    @CurrentPrincipal() principal: Principal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.preauth.submit(
      principal.tenantId,
      serviceOrderId,
      actorOf(principal),
    );
  }
}

/**
 * 428 `PRECONDITION_REQUIRED` — §3.13.
 *
 * Built on `HttpException` directly because Nest ships no 428, and the status
 * carries the recovery: a 400 tells a client its request was malformed and must
 * not be retried (§3.9: "4xx other than 429 must not be retried — the request is
 * wrong and will stay wrong"), whereas 428 tells it exactly what to do next —
 * re-read the resource, take its ETag, send it back. Same refusal, opposite
 * instruction.
 */
class PreconditionRequiredException extends HttpException {
  constructor(resource: string) {
    super(
      {
        code: 'PRECONDITION_REQUIRED',
        message: new PreconditionRequiredError(resource).message,
      },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
}
