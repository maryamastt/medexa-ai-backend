import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { BypassEligibilityDto, ResolveEligibilityDto, ResolveReviewDto } from './dto/eligibility.dto';
import { EligibilityService } from './eligibility.service';
import { AuthenticatedUser } from './eligibility.types';

interface TenantContext { id: string }

@ApiTags('eligibility')
@Controller()
export class EligibilityController {
  constructor(private readonly service: EligibilityService) {}

  @Get('eligibility/status')
  status() { return this.service.status(); }

  @Post('visits/:visitId/eligibility')
  @RequirePermission('eligibility:run')
  @Audit('eligibility.run')
  async run(
    @Param('visitId') visitId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-eligibility-scenario') scenario: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.service.run(tenant.id, visitId, user, scenario, idempotencyKey);
    response.status(result.idempotentReplay ? 200 : 201);
    return result;
  }

  @Get('visits/:visitId/eligibility')
  @RequirePermission('eligibility:read')
  current(@Param('visitId') visitId: string, @CurrentTenant() tenant: TenantContext) {
    return this.service.current(tenant.id, visitId);
  }

  @Get('visits/:visitId/eligibility/history')
  @RequirePermission('eligibility:read')
  history(@Param('visitId') visitId: string, @CurrentTenant() tenant: TenantContext) {
    return this.service.history(tenant.id, visitId);
  }

  @Get('visits/:visitId/eligibility/benefits')
  @RequirePermission('eligibility:read')
  benefits(@Param('visitId') visitId: string, @CurrentTenant() tenant: TenantContext) {
    return this.service.benefits(tenant.id, visitId);
  }

  @Post('visits/:visitId/eligibility/resolve')
  @RequirePermission('eligibility:run')
  @Audit('eligibility.resolve')
  resolve(
    @Param('visitId') visitId: string,
    @Body() body: ResolveEligibilityDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.resolve(tenant.id, visitId, body.candidateId, user, body.note);
  }

  @Post('visits/:visitId/eligibility/bypass')
  @RequirePermission('eligibility:bypass')
  @Audit('eligibility.bypass')
  bypass(
    @Param('visitId') visitId: string,
    @Body() body: BypassEligibilityDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.bypass(tenant.id, visitId, body.justification, user);
  }

  @Post('visits/:visitId/eligibility/reconcile')
  @RequirePermission('eligibility:run')
  @Audit('eligibility.reconcile')
  reconcile(
    @Param('visitId') visitId: string,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-eligibility-scenario') scenario: string | undefined,
  ) {
    return this.service.reconcile(tenant.id, visitId, user, scenario);
  }

  @Get('eligibility/bypass/unreconciled')
  @RequirePermission('eligibility:read')
  unreconciledBypasses(@CurrentTenant() tenant: TenantContext) {
    return this.service.unreconciledBypasses(tenant.id);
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
