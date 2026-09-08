import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RequireScopes } from '../../common/decorators/authz.decorator';
import { Scope } from '../../common/auth/scopes';
import { CurrentPrincipal } from '../../common/decorators/current-principal.decorator';
import type { Principal } from '../../common/auth/principal';
import { AssessPreauthDto } from './dto/assess.dto';
import { SubmitPreauthDto } from './dto/submit.dto';
import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';
import { PreauthService } from './preauth.service';
import { actorOf } from './audit-actor';

/**
 * The canonical pre-authorization surface — API Specification §5.6.
 *
 * ── Why this controller exists ─────────────────────────────────────────────
 * The specification addresses pre-auth as `/v1/orders/{orderId}/authorization/*`
 * — the service order is the subject of the determination (WP-173), so the
 * order owns the path. `PreauthController` grew a different shape,
 * `/v1/preauth/orders/{id}/*`, and every client written against the contract
 * gets a 404 from a server that is otherwise behaving correctly.
 *
 * This is a second controller rather than a rewrite of the first for one
 * reason: the existing paths are in use, and moving them would break callers
 * mid-flight to fix a defect none of them caused. Both surfaces delegate to the
 * same `PreauthService`, so there is exactly one implementation and no chance
 * of the two drifting. `PreauthController`'s routes are the deprecated alias;
 * these are the contract.
 *
 * ── Scopes ─────────────────────────────────────────────────────────────────
 * Declared as the specification declares them, which differs from the legacy
 * routes in two places: `assess` takes `preauth:run` (not `:write`), and
 * `submit` takes `preauth:submit`. `PREAUTH_RUN` is granted alongside
 * `PREAUTH_WRITE` in `COORDINATOR_DESK`, so no principal loses access — the
 * routes simply now say what the contract says they say.
 */
@ApiTags('preauth')
@ApiBearerAuth()
@Controller('orders/:serviceOrderId/authorization')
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
    summary: 'The drafted FHIR ClaimResponse (WP-68), before any payer decision',
  })
  response(
    @Param('serviceOrderId', ParseUUIDPipe) serviceOrderId: string,
    @CurrentPrincipal() principal: Principal,
  ) {
    return this.preauth.getClaimResponse(principal.tenantId, serviceOrderId);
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

  @Post('submit')
  @RequireScopes(Scope.PREAUTH_SUBMIT)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({
    summary: 'Submit the Prior.Request to DHPO',
    description: 'Requires a recorded human approval — there is no auto-submit path.',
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
