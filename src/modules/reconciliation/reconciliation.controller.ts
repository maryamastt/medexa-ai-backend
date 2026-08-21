import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  FlagVarianceDto,
  FlagVarianceResponseDto,
} from './dto/flag-variance.dto';
import {
  RemittanceIngestDto,
  RemittanceIngestResponseDto,
} from './dto/ingest-remittance.dto';
import {
  PostPaymentDto,
  PostPaymentResponseDto,
} from './dto/post-payment.dto';
import {
  RemittanceWorklistQueryDto,
  RemittanceWorklistSummaryDto,
} from './dto/remittance-worklist.dto';
import {
  ResolveExceptionDto,
  ResolveExceptionResponseDto,
} from './dto/resolve-exception.dto';
import {
  ResolveVarianceDto,
  ResolveVarianceResponseDto,
} from './dto/resolve-variance.dto';
import { ReviewAgentDecisionDto } from './dto/review-agent-decision.dto';
import { ReconciliationService } from './reconciliation.service';

@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller()
export class ReconciliationController {
  constructor(private readonly service: ReconciliationService) {}

  @Get('reconciliation/status')
  @ApiOperation({ summary: 'Get reconciliation module health and metrics' })
  status() {
    return this.service.status();
  }

  @Post('remittances/ingest')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ingest Inbound Remittance.Advice (ERA)',
    description:
      'WP-79 Ingests electronic remittance advice payload, deduplicates on transaction reference, and executes matching & rollup pipeline.',
  })
  @ApiResponse({ status: 202, description: 'ERA ingested and queued', type: RemittanceIngestResponseDto })
  async ingest(
    @Body() dto: RemittanceIngestDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ): Promise<RemittanceIngestResponseDto> {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.ingestRemittance(dto, tenantId);
  }

  @Get(['remittances', 'reconciliation'])
  @ApiOperation({ summary: 'List Remittances Worklist', description: 'Query ERA settlements with rollup status and investigation alerts.' })
  @ApiResponse({ status: 200, type: [RemittanceWorklistSummaryDto] })
  async listRemittances(
    @Query() query: RemittanceWorklistQueryDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.getRemittanceWorklist(tenantId, query);
  }

  @Get('remittances/:id')
  @ApiOperation({ summary: 'Retrieve Remittance Details & Lines' })
  @ApiParam({ name: 'id', description: 'Remittance UUID' })
  async getRemittance(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.getRemittanceById(id, tenantId);
  }

  @Get(['cases/:caseId/reconciliation', 'claim/:caseId/reconciliation'])
  @ApiOperation({ summary: 'Retrieve Claim Reconciliation Comparison' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID or claim reference (e.g. CLM-1002)' })
  async getCaseReconciliation(
    @Param('caseId') caseId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.getCaseReconciliation(caseId, tenantId);
  }

  @Post(['cases/:caseId/reconciliation/run', 'claim/:caseId/reconciliation/run'])
  @ApiOperation({ summary: 'Re-run Reconciliation Pipeline' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  async runReconciliation(
    @Param('caseId') caseId: string,
    @Body() body: { remittance_id?: string; remittanceId?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.rerunReconciliation(caseId, body?.remittance_id ?? body?.remittanceId, tenantId);
  }

  @Post([
    'cases/:caseId/reconciliation/post',
    'cases/:caseId/reconciliation/post-payment',
    'claim/:caseId/reconciliation/post',
    'claim/:caseId/reconciliation/post-payment',
  ])
  @ApiOperation({
    summary: 'Post Payment Settlement',
    description:
      'WP-83 Idempotently posts settled payment, validates WP-86 investigation gate, and transitions Case payment_status to Paid, PartiallyPaid, or Denied.',
  })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  @ApiResponse({ status: 200, type: PostPaymentResponseDto })
  async postPayment(
    @Param('caseId') caseId: string,
    @Body() dto: PostPaymentDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ): Promise<PostPaymentResponseDto> {
    const tenantId = tenantHeader ?? 'tenant-default';
    const reviewerId = userId ?? 'user-reviewer';
    return this.service.postPayment(caseId, dto, tenantId, reviewerId);
  }

  @Post(['cases/:caseId/reconciliation/flag-variance', 'claim/:caseId/reconciliation/flag-variance'])
  @ApiOperation({
    summary: 'Flag Disputed Variance & Route to Appeal',
    description:
      'WP-84 & WP-85 Flags aggregate shortfall dispute, excludes contractual write-offs, and auto-seeds DenialCase + Appeal for genuine underpayments.',
  })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  @ApiResponse({ status: 200, type: FlagVarianceResponseDto })
  async flagVariance(
    @Param('caseId') caseId: string,
    @Body() dto: FlagVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ): Promise<FlagVarianceResponseDto> {
    const tenantId = tenantHeader ?? 'tenant-default';
    const reviewerId = userId ?? 'user-reviewer';
    return this.service.flagVariance(caseId, dto, tenantId, reviewerId);
  }

  @Post(['cases/:caseId/reconciliation/resolve-variance', 'claim/:caseId/reconciliation/resolve-variance'])
  @ApiOperation({ summary: 'Resolve Variance via Case ID' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  async resolveVarianceForCase(
    @Param('caseId') caseId: string,
    @Body() body: any,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    const actorId = userId ?? 'user-reviewer';
    return this.service.resolveVarianceForCase(caseId, body, tenantId, actorId);
  }

  @Post(['cases/:caseId/reconciliation/review-decision', 'claim/:caseId/reconciliation/review-decision'])
  @ApiOperation({ summary: 'Record Human Review of Agent Decision' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  async reviewDecision(
    @Param('caseId') caseId: string,
    @Body() dto: ReviewAgentDecisionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    const reviewerId = userId ?? 'user-reviewer';
    return this.service.reviewAgentDecision(caseId, dto, tenantId, reviewerId);
  }

  @Get(['cases/:caseId/reconciliation/exceptions', 'claim/:caseId/reconciliation/exceptions'])
  @ApiOperation({ summary: 'List Unmatched Line Exceptions for Claim', description: 'WP-86 Worklist of ExtraRemitLine, MissingRemitLine, and ParseFailure items.' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  async getExceptions(
    @Param('caseId') caseId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.getExceptions(caseId, tenantId);
  }

  @Post([
    'cases/:caseId/reconciliation/exceptions/:exceptionId/resolve',
    'claim/:caseId/reconciliation/exceptions/:exceptionId/resolve',
  ])
  @ApiOperation({ summary: 'Resolve Unmatched Exception & Clear Gate', description: 'WP-86 Resolves discrepancy and unlocks payment posting gate if all exceptions cleared.' })
  @ApiParam({ name: 'caseId', description: 'Clinical case ID' })
  @ApiParam({ name: 'exceptionId', description: 'Exception record UUID' })
  @ApiResponse({ status: 200, type: ResolveExceptionResponseDto })
  async resolveException(
    @Param('caseId') caseId: string,
    @Param('exceptionId') exceptionId: string,
    @Body() dto: ResolveExceptionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ): Promise<ResolveExceptionResponseDto> {
    const tenantId = tenantHeader ?? 'tenant-default';
    const actorId = userId ?? 'user-investigator';
    return this.service.resolveException(caseId, exceptionId, dto, tenantId, actorId);
  }

  @Post('variances/:id/resolve')
  @ApiOperation({ summary: 'Resolve Disputed Variance', description: 'Marks variance as Recovered or WrittenOff, updating linked Appeal status.' })
  @ApiParam({ name: 'id', description: 'Variance UUID' })
  @ApiResponse({ status: 200, type: ResolveVarianceResponseDto })
  async resolveVariance(
    @Param('id') id: string,
    @Body() dto: ResolveVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userId?: string,
  ): Promise<ResolveVarianceResponseDto> {
    const tenantId = tenantHeader ?? 'tenant-default';
    const actorId = userId ?? 'user-reviewer';
    return this.service.resolveVariance(id, dto, tenantId, actorId);
  }
}
