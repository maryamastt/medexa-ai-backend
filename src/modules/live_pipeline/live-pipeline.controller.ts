import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../eligibility/eligibility.types';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { isLivePipelineEnabled } from './live-pipeline.constants';
import { LivePipelineOrchestratorService } from './live-pipeline-orchestrator.service';
import { LivePipelineReadinessService } from './live-pipeline-readiness.service';
import { runToStatusResponse } from './live-pipeline-response.mapper';
import { RunLivePipelineDto } from './dto/run-live-pipeline.dto';
import { labActorFromUser } from './live-pipeline-lab-actor';
import { DEMO_RUN_TENANT_ID } from '../demo_run/demo-run.constants';

@ApiTags('demo')
@Controller('demo')
export class LivePipelineController {
  constructor(
    private readonly orchestrator: LivePipelineOrchestratorService,
    private readonly readiness: LivePipelineReadinessService,
    private readonly tenancy: TenancyService,
  ) {}

  private assertEnabled(): void {
    if (!isLivePipelineEnabled()) {
      throw new ForbiddenException('LIVE_PIPELINE_ENABLED is not active');
    }
  }

  private tenantId(req: Request, bodyTenant?: string): string {
    const headerTenant = this.tenancy.resolveTenantId(req.headers as Record<string, string>);
    const tenant =
      bodyTenant ??
      headerTenant ??
      currentTenantId() ??
      getProductionFallbackTenantId() ??
      DEMO_RUN_TENANT_ID;
    return tenant;
  }

  private baseUrl(req: Request): string {
    const prefix = (process.env.API_PREFIX ?? 'api/v1').replace(/^\/+|\/+$/g, '');
    return `${req.protocol}://${req.get('host')}/${prefix}`;
  }

  @Get('live-pipeline/readiness')
  @ApiOperation({ summary: 'Preflight checks for live 5-agent pipeline lab' })
  async readinessCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    if (!isLivePipelineEnabled()) {
      return this.readiness.check([]);
    }
    const actor = labActorFromUser(user, this.tenantId(req));
    return this.readiness.check(actor.scopes);
  }

  @Post('run-live-pipeline/')
  @ApiOperation({ summary: 'Start live pipeline — check-in + eligibility agent' })
  async start(
    @Body() dto: RunLivePipelineDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    const tenantId = this.tenantId(req, dto.tenantId);
    const actor = labActorFromUser(user, tenantId);
    const run = this.orchestrator.startRun(dto.scenario, tenantId);
    const updated = await this.orchestrator.runEligibility(run.operationId, actor);
    const base = this.baseUrl(req);
    const status = runToStatusResponse(updated, base);
    return {
      ...status,
      message: 'Eligibility stage complete — confirm to continue',
    };
  }

  @Get('status/:operationId/')
  @ApiOperation({ summary: 'Poll live pipeline run state' })
  status(
    @Param('operationId') operationId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    const run = this.orchestrator.getRun(operationId);
    return runToStatusResponse(run, this.baseUrl(req));
  }

  @Post('status/:operationId/confirm-eligibility/')
  @ApiOperation({ summary: 'Gate — bootstrap case + preauth + claims scrub' })
  async confirmEligibility(
    @Param('operationId') operationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    const actor = labActorFromUser(user, this.tenantId(req));
    const run = await this.orchestrator.confirmEligibility(operationId, actor);
    return runToStatusResponse(run, this.baseUrl(req));
  }

  @Post('status/:operationId/satisfy-docs/')
  @ApiOperation({ summary: 'Doc-gate — satisfy clinical docs and re-run preauth' })
  async satisfyDocs(
    @Param('operationId') operationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    const actor = labActorFromUser(user, this.tenantId(req));
    const run = await this.orchestrator.satisfyDocs(operationId, actor);
    return runToStatusResponse(run, this.baseUrl(req));
  }

  @Post('status/:operationId/submit-claim/')
  @ApiOperation({ summary: 'Gate — submit claim, ERA ingest, recon, appeals branch' })
  async submitClaim(
    @Param('operationId') operationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    const actor = labActorFromUser(user, this.tenantId(req));
    const run = await this.orchestrator.submitClaim(operationId, actor);
    return runToStatusResponse(run, this.baseUrl(req));
  }
}
