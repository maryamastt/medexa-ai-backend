import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Res,
  UsePipes, ValidationPipe,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import {
  BypassEligibilityDto, ResolveEligibilityDto, ResolveReviewDto, RunEligibilityDto,
} from './dto/eligibility.dto';
import { EligibilityError } from './eligibility.error';
import { EligibilityService } from './eligibility.service';
import {
  presentBenefit, presentEligibilityResult, presentOperationStatus,
} from './eligibility.presenter';
import { AuthenticatedUser, VisitType } from './eligibility.types';

interface TenantContext { id: string }

@ApiTags('eligibility')
@Controller()
@UsePipes(new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  exceptionFactory: () => new EligibilityError(
    'VALIDATION_FAILED',
    'The Eligibility request failed validation.',
    HttpStatus.UNPROCESSABLE_ENTITY,
  ),
}))
export class EligibilityController {
  constructor(private readonly service: EligibilityService) {}

  @Get('eligibility/status')
  status() { return this.service.status(); }

  @Post('visits/:visitId/eligibility')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('eligibility:run')
  @Audit('eligibility.run')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Run a new visit-scoped Eligibility verification' })
  async run(
    @Param('visitId') visitId: string,
    @Body() body: RunEligibilityDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-eligibility-scenario') scenario: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const result = await this.service.run(
      tenant.id, visitId, user, scenario, idempotencyKey,
      { force: body.force, reason: body.reason },
    );
    return presentOperationStatus(visitId, result);
  }

  @Get('visits/:visitId/eligibility')
  @RequirePermission('eligibility:read')
  async current(
    @Param('visitId') visitId: string,
    @CurrentTenant() tenant: TenantContext,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.service.current(tenant.id, visitId);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('ETag', `\"${result.id}\"`);
    return presentEligibilityResult(result);
  }

  @Get('visits/:visitId/eligibility/history')
  @RequirePermission('eligibility:read')
  async history(@Param('visitId') visitId: string, @CurrentTenant() tenant: TenantContext) {
    return { items: (await this.service.history(tenant.id, visitId)).map(presentEligibilityResult) };
  }

  @Get('visits/:visitId/eligibility/benefits')
  @RequirePermission('eligibility:read')
  async benefits(@Param('visitId') visitId: string, @CurrentTenant() tenant: TenantContext) {
    return { items: (await this.service.benefits(tenant.id, visitId)).map(presentBenefit) };
  }

  @Post('visits/:visitId/eligibility/resolve')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('eligibility:run')
  @Audit('eligibility.resolve')
  resolve(
    @Param('visitId') visitId: string,
    @Body() body: ResolveEligibilityDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('if-match') ifMatch: string | undefined,
  ) {
    if (!ifMatch) {
      throw new EligibilityError(
        'VALIDATION_FAILED', 'If-Match is required to resolve an ambiguous result.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return this.service
      .resolve(tenant.id, visitId, body.candidateId, user, body.note, ifMatch)
      .then((result) => presentOperationStatus(visitId, result));
  }

  @Post('visits/:visitId/eligibility/bypass')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('eligibility:bypass')
  @Audit('eligibility.bypass')
  bypass(
    @Param('visitId') visitId: string,
    @Body() body: BypassEligibilityDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.bypass(
      tenant.id, visitId, body.justification, user, body.authorizedBy,
      body.visitType as VisitType,
    ).then(presentEligibilityResult);
  }

  @Post('visits/:visitId/eligibility/reconcile')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('eligibility:run')
  @Audit('eligibility.reconcile')
  reconcile(
    @Param('visitId') visitId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-eligibility-scenario') scenario: string | undefined,
  ) {
    return this.service.reconcile(tenant.id, visitId, user, scenario)
      .then(presentEligibilityResult);
  }

  @Get('reviewer-inbox/eligibility')
  @RequirePermission('eligibility:read')
  reviewerInbox(@CurrentTenant() tenant: TenantContext) {
    return this.service.reviewerInbox(tenant.id);
  }

  @Post('reviewer-inbox/eligibility/:reviewId/resolve')
  @RequirePermission('eligibility:run')
  @Audit('eligibility.review.resolve')
  resolveReview(
    @Param('reviewId') reviewId: string,
    @Body() body: ResolveReviewDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.resolveReview(tenant.id, reviewId, user, body.decision, body.explanation);
  }
}
