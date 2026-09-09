import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { currentTenantId, isUuid } from '../../common/tenancy/tenant-context';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { FlagVarianceDto } from './dto/flag-variance.dto';
import { RemittanceIngestDto } from './dto/ingest-remittance.dto';
import { PostPaymentDto } from './dto/post-payment.dto';
import { RemittanceWorklistQueryDto } from './dto/remittance-worklist.dto';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';
import { ResolveVarianceDto } from './dto/resolve-variance.dto';
import { ReviewAgentDecisionDto } from './dto/review-agent-decision.dto';
import { ReviewCrossEraSuggestionDto } from './dto/review-cross-era.dto';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationExceptionFilter } from './filters/recon-exception.filter';

/**
 * Reconciliation HTTP surface — worklist + remittance ingest + claim-scoped
 * routes expected by the FE (`/claim/:id/reconciliation/...`).
 * Spec aliases: remittances, cases/:id/reconciliation, variances, trust, divergences, learning.
 */
@ApiTags('reconciliation')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class ReconciliationController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  /** Strictly requires a valid UUID tenant header; throws ForbiddenException if missing or non-UUID. */
  private tenant(header?: string): string {
    const fromAls = currentTenantId();
    if (fromAls && isUuid(fromAls)) return fromAls;
    return this.tenancy.resolveForRequest({ headerTenant: header?.trim() || null });
  }
  @Get(['reconciliation/status', 'api/reconciliation/status'])
  moduleStatus() {
    return this.service.status();
  }

  @Get([
    'reconciliation',
    'reconciliation/remittances',
    'remittances',
    'api/reconciliation',
    'api/reconciliation/remittances',
  ])
  worklist(
    @Query() query: RemittanceWorklistQueryDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getRemittanceWorklist(this.tenant(tenantHeader), query);
  }

  @Get([
    'remittances/:remittanceId',
    'reconciliation/remittances/:remittanceId',
    'api/remittances/:remittanceId',
  ])
  getRemittance(
    @Param('remittanceId') remittanceId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getRemittanceDetail(remittanceId, this.tenant(tenantHeader));
  }

  @Post([
    'reconciliation/remittances/ingest',
    'remittances/ingest',
    'api/remittances/ingest',
    'reconciliation/remittances',
    'remittances',
    'api/reconciliation/remittances',
  ])
  ingest(
    @Body() dto: RemittanceIngestDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.ingestRemittance(dto, this.tenant(tenantHeader));
  }

  @Get([
    'reconciliation/variances',
    'variances',
    'api/reconciliation/variances',
  ])
  listVariances(@Headers('x-tenant-id') tenantHeader?: string) {
    return this.service.listVariances(this.tenant(tenantHeader));
  }

  @Post([
    'variances/:varianceId/resolve',
    'reconciliation/variances/:varianceId/resolve',
    'api/variances/:varianceId/resolve',
  ])
  resolveVarianceById(
    @Param('varianceId') varianceId: string,
    @Body() dto: ResolveVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveVariance(
      varianceId,
      dto,
      this.tenant(tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }

  @Get([
    'reconciliation/trust/cells',
    'reconciliation/trust',
    'api/reconciliation/trust/cells',
    'api/reconciliation/trust',
  ])
  trustCells(@Headers('x-tenant-id') tenantHeader?: string) {
    return this.service.listTrustCells(this.tenant(tenantHeader));
  }

  @Get([
    'reconciliation/divergences',
    'api/reconciliation/divergences',
  ])
  listDivergences(
    @Query('status') status?: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.listDivergences(this.tenant(tenantHeader), status);
  }

  @Get([
    'reconciliation/divergences/:id',
    'api/reconciliation/divergences/:id',
  ])
  getDivergence(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getDivergence(this.tenant(tenantHeader), id);
  }

  @Post([
    'reconciliation/divergences/:id/resolve',
    'api/reconciliation/divergences/:id/resolve',
  ])
  resolveDivergence(
    @Param('id') id: string,
    @Body() body: { category?: string; notes?: string; reasonCategory?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveDivergence(
      this.tenant(tenantHeader),
      id,
      {
        category: String(body.category ?? body.reasonCategory ?? ''),
        notes: String(body.notes ?? ''),
      },
      userSub ?? 'user-reviewer',
    );
  }

  @Get([
    'reconciliation/learning',
    'reconciliation/learning-feed',
    'api/reconciliation/learning',
    'api/reconciliation/learning-feed',
  ])
  learningFeed(
    @Query('limit') limit?: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const n = limit ? Number(limit) : 50;
    return this.service.listLearningEvents(
      this.tenant(tenantHeader),
      Number.isFinite(n) ? n : 50,
    );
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

  @Post([
    'claim/:claimId/reconciliation/review-cross-era',
    'api/claim/:claimId/reconciliation/review-cross-era',
  ])
  reviewCrossEra(
    @Param('claimId') claimId: string,
    @Body() dto: ReviewCrossEraSuggestionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.reviewCrossEraSuggestion(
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
