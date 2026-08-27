import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { currentTenantId } from '../../common/tenancy/tenant-context';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { FlagVarianceDto } from './dto/flag-variance.dto';
import { RemittanceIngestDto } from './dto/ingest-remittance.dto';
import { PostPaymentDto } from './dto/post-payment.dto';
import { RemittanceWorklistQueryDto } from './dto/remittance-worklist.dto';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';
import { ResolveVarianceDto } from './dto/resolve-variance.dto';
import { ReviewAgentDecisionDto } from './dto/review-agent-decision.dto';
import { ReconciliationService } from './reconciliation.service';

/**
 * Reconciliation HTTP surface — worklist + remittance ingest + claim-scoped
 * routes expected by the FE (`/claim/:id/reconciliation/...`).
 */
@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller()
export class ReconciliationController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  /** P0 Aurora: always a UUID tenant (maps non-UUID → DEV_TENANT_UUID in non-prod). */
  private tenant(header?: string): string {
    const fromAls = currentTenantId();
    if (fromAls) return fromAls;
    return this.tenancy.resolveForRequest({ headerTenant: header?.trim() || null });
  }
  @Get(['reconciliation/status', 'api/reconciliation/status'])
  moduleStatus() {
    return this.service.status();
  }

  @Get(['reconciliation', 'reconciliation/remittances', 'api/reconciliation'])
  worklist(
    @Query() query: RemittanceWorklistQueryDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getRemittanceWorklist(this.tenant(tenantHeader), query);
  }

  @Post(['reconciliation/remittances', 'api/reconciliation/remittances'])
  ingest(
    @Body() dto: RemittanceIngestDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.ingestRemittance(dto, this.tenant(tenantHeader));
  }

  @Get([
    'claim/:claimId/reconciliation',
    'cases/:claimId/reconciliation',
    'api/claim/:claimId/reconciliation',
  ])
  getClaimRecon(
    @Param('claimId') claimId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getCaseReconciliation(claimId, this.tenant(tenantHeader));
  }

  @Post([
    'claim/:claimId/reconciliation/run',
    'cases/:claimId/reconciliation/run',
    'api/claim/:claimId/reconciliation/run',
  ])
  run(
    @Param('claimId') claimId: string,
    @Body() body: { remittance_id?: string; remittanceId?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.rerunReconciliation(
      claimId,
      body.remittanceId ?? body.remittance_id,
      this.tenant(tenantHeader),
    );
  }

  @Post([
    'claim/:claimId/reconciliation/post-payment',
    'cases/:claimId/reconciliation/post',
    'api/claim/:claimId/reconciliation/post-payment',
  ])
  postPayment(
    @Param('claimId') claimId: string,
    @Body() dto: PostPaymentDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.postPayment(
      claimId,
      dto,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post([
    'claim/:claimId/reconciliation/flag-variance',
    'api/claim/:claimId/reconciliation/flag-variance',
  ])
  flagVariance(
    @Param('claimId') claimId: string,
    @Body() dto: FlagVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.flagVariance(
      claimId,
      dto,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post([
    'claim/:claimId/reconciliation/resolve-variance',
    'api/claim/:claimId/reconciliation/resolve-variance',
  ])
  resolveVariance(
    @Param('claimId') claimId: string,
    @Body() body: ResolveVarianceDto & Record<string, unknown>,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveVarianceForCase(
      claimId,
      body,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Post([
    'claim/:claimId/reconciliation/review-decision',
    'api/claim/:claimId/reconciliation/review-decision',
  ])
  reviewDecision(
    @Param('claimId') claimId: string,
    @Body() dto: ReviewAgentDecisionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.reviewAgentDecision(
      claimId,
      dto,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Get([
    'claim/:claimId/reconciliation/exceptions',
    'api/claim/:claimId/reconciliation/exceptions',
  ])
  listExceptions(
    @Param('claimId') claimId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getExceptions(claimId, this.tenant(tenantHeader));
  }

  @Post([
    'claim/:claimId/reconciliation/exceptions/:exceptionId/resolve',
    'api/claim/:claimId/reconciliation/exceptions/:exceptionId/resolve',
  ])
  resolveException(
    @Param('claimId') claimId: string,
    @Param('exceptionId') exceptionId: string,
    @Body() dto: ResolveExceptionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveException(
      claimId,
      exceptionId,
      dto,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }
}
