import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TenancyService } from '../../../common/tenancy/tenancy.service';
import { FlagVarianceDto } from '../dto/flag-variance.dto';
import { PostPaymentDto } from '../dto/post-payment.dto';
import { ResolveVarianceDto } from '../dto/resolve-variance.dto';
import { ReviewAgentDecisionDto } from '../dto/review-agent-decision.dto';
import { ReviewCrossEraSuggestionDto } from '../dto/review-cross-era.dto';
import { ReconciliationService } from '../reconciliation.service';
import { ReconciliationExceptionFilter } from '../filters/recon-exception.filter';
import { resolveTenant } from './tenant-resolver';

@ApiTags('reconciliation-case')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class CaseReconciliationController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get(['cases/:claimId/reconciliation', 'claim/:claimId/reconciliation'])
  getClaimRecon(
    @Param('claimId') claimId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getCaseReconciliation(claimId, resolveTenant(this.tenancy, tenantHeader));
  }

  @Post(['cases/:claimId/reconciliation/run', 'claim/:claimId/reconciliation/run'])
  run(
    @Param('claimId') claimId: string,
    @Body() body: { remittance_id?: string; remittanceId?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.rerunReconciliation(
      claimId,
      body.remittanceId ?? body.remittance_id,
      resolveTenant(this.tenancy, tenantHeader),
    );
  }

  @Post(['cases/:claimId/reconciliation/post', 'claim/:claimId/reconciliation/post-payment'])
  postPayment(
    @Param('claimId') claimId: string,
    @Body() dto: PostPaymentDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.postPayment(
      claimId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post(['cases/:claimId/reconciliation/flag-variance', 'claim/:claimId/reconciliation/flag-variance'])
  flagVariance(
    @Param('claimId') claimId: string,
    @Body() dto: FlagVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.flagVariance(
      claimId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post(['cases/:claimId/reconciliation/resolve-variance', 'claim/:claimId/reconciliation/resolve-variance'])
  resolveVariance(
    @Param('claimId') claimId: string,
    @Body() body: ResolveVarianceDto & Record<string, unknown>,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveVarianceForCase(
      claimId,
      body,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post(['cases/:claimId/reconciliation/review-decision', 'claim/:claimId/review-decision'])
  reviewDecision(
    @Param('claimId') claimId: string,
    @Body() dto: ReviewAgentDecisionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.reviewAgentDecision(
      claimId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post(['cases/:claimId/reconciliation/review-cross-era', 'claim/:claimId/reconciliation/review-cross-era'])
  reviewCrossEra(
    @Param('claimId') claimId: string,
    @Body() dto: ReviewCrossEraSuggestionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.reviewCrossEraSuggestion(
      claimId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }
}
