import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { DenialsService } from './denials.service';
import { ResolveDenialDto } from './dto/resolve-denial.dto';
import { TransitionDenialDto } from './dto/transition-denial.dto';
import { SubmitAppealDto } from './dto/submit-appeal.dto';
import { AppealsAgent } from './services/appeals-agent';

@ApiTags('denials')
@Controller('denials')
export class DenialsController {
  constructor(
    private readonly service: DenialsService,
    private readonly tenancy: TenancyService,
    private readonly appealsAgent: AppealsAgent,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Denials module status' })
  status() {
    return this.service.status();
  }

  @Get('hical-reports')
  @ApiOperation({ summary: 'List HICAL reports for statutory compliance' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async listHical(@Headers() headers: Record<string, string | string[] | undefined>) {
    const tenantId = this.tenancy.resolveTenantId(headers) ?? undefined;
    return this.service.listHicalReports(tenantId);
  }

  @Get()
  @ApiOperation({ summary: 'List denial cases (tenant-scoped, last 200)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async list(@Headers() headers: Record<string, string | string[] | undefined>) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      undefined;
    return this.service.list(tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get denial case by ID' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    const denial = await this.service.getById(id);
    return this.service.serializeDenial(denial);
  }

  @Post(':id/draft')
  @ApiOperation({ summary: 'Generate / fetch appeal draft via AI AppealsAgent' })
  async draftAppeal(@Param('id', ParseUUIDPipe) id: string) {
    return this.appealsAgent.runPipeline(id);
  }

  @Post(':id/resolve')
  @ApiOperation({ summary: 'Resolve denial as won|lost' })
  @ApiBody({ type: ResolveDenialDto })
  async resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveDenialDto,
    @Headers('x-actor-id') actorId?: string,
  ) {
    return this.service.resolveDenial({
      denialId: id,
      outcome: body.outcome,
      actorId: actorId || null,
    });
  }

  @Post(':id/transition')
  @ApiOperation({ summary: 'Transition denial case status (state machine)' })
  @ApiBody({ type: TransitionDenialDto })
  async transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TransitionDenialDto,
    @Headers('x-actor-id') actorId?: string,
    @Headers('x-actor-name') actorName?: string,
  ) {
    const denial = await this.service.transitionState({
      denialCaseId: id,
      newStatus: body.status,
      actorId: actorId || null,
      actorName: actorName || null,
      reason: body.reason ?? null,
    });
    return this.service.serializeDenial(denial);
  }

  @Post(':id/submit-appeal')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({
    summary: 'Submit appeal via eClaimLink XML dispatch (WP-91 / WP-92)',
    description:
      'Transmits signed eClaimLink Claim.Submission XML with Resubmission.Type (Correction or InternalComplaint) to DHPO/EDCH. Fully idempotent via idempotency_record table.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Optional client idempotency key (defaults to deterministic key per denial)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: SubmitAppealDto, required: false })
  async submitAppeal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: SubmitAppealDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId = tenantHeader || undefined;
    return this.service.submitAppeal(id, body, actorId || 'reviewer', tenantId);
  }
}

