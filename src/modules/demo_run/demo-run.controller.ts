import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { isDemoRunEnabled } from './demo-run.constants';
import { DemoRunService } from './demo-run.service';
import { SimulateEraDto } from './dto/simulate-era.dto';

@ApiTags('demo-run')
@Controller('demo-run')
export class DemoRunController {
  constructor(
    private readonly service: DemoRunService,
    private readonly tenancy: TenancyService,
  ) {}

  private assertEnabled(): void {
    if (!isDemoRunEnabled()) {
      throw new ForbiddenException('DEMO_RUN_ENABLED is not active');
    }
  }

  private tenantId(req: Request): string {
    const id = this.tenancy.resolveTenantId(req.headers as Record<string, string>);
    if (!id) throw new ForbiddenException('Tenant required');
    return id;
  }

  @Get('status')
  status() {
    return { module: 'demo_run', enabled: isDemoRunEnabled() };
  }

  @Get('profiles')
  @ApiOperation({ summary: 'List demo patient fact profiles (inputs only)' })
  profiles() {
    this.assertEnabled();
    return { data: this.service.listProfiles() };
  }

  @Get('work-queue')
  @ApiOperation({ summary: 'Live claims work queue for demo tenant' })
  async workQueue(@Req() req: Request) {
    this.assertEnabled();
    return { data: await this.service.workQueue(this.tenantId(req)) };
  }

  @Get('cases/:caseId/agent-timeline')
  @ApiOperation({ summary: 'AgentDecision timeline for a case' })
  async agentTimeline(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    return { data: await this.service.agentTimeline(caseId, this.tenantId(req)) };
  }

  @Post('cases/:caseId/simulate-era')
  @ApiOperation({ summary: 'Ingest remittance with optional knobs (replay ERA)' })
  async simulateEra(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Body() dto: SimulateEraDto,
  ) {
    this.assertEnabled();
    return this.service.simulateEra(caseId, this.tenantId(req), dto);
  }

  @Post('cases/:caseId/satisfy-clinical-docs')
  @ApiOperation({ summary: 'Mark missing clinical document facts as SATISFIED (demo fact update)' })
  async satisfyDocs(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    await this.service.satisfyClinicalDocs(caseId, this.tenantId(req));
    return { status: 'ok' };
  }

  @Get('cases/:caseId/denial-context')
  @ApiOperation({ summary: 'Denial/appeal context for a demo case (if any)' })
  async denialContext(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    return { data: await this.service.denialContext(caseId, this.tenantId(req)) };
  }

  @Post('variances/:varianceId/create-denial')
  @ApiOperation({ summary: 'Persist denial + draft appeal from recon variance' })
  async createDenial(
    @Param('varianceId', ParseUUIDPipe) varianceId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    return this.service.createDenialFromVariance(varianceId, this.tenantId(req));
  }

  @Post('denials/:denialCaseId/run-pipeline')
  @ApiOperation({ summary: 'AppealsAgent.runPipeline — draft/score only' })
  async runPipeline(
    @Param('denialCaseId', ParseUUIDPipe) denialCaseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    return this.service.runAppealPipeline(denialCaseId, this.tenantId(req));
  }

  @Post('denials/:denialCaseId/submit-appeal')
  @ApiOperation({ summary: 'Mock WP-91 submit — PENDING, no payer ACK' })
  async submitAppeal(
    @Param('denialCaseId', ParseUUIDPipe) denialCaseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    return this.service.submitAppealMock(denialCaseId, this.tenantId(req));
  }

  @Post('cases/:caseId/prepare-claim-resubmit')
  @ApiOperation({ summary: 'Explicit WP-78 loop prep — bump era iteration, reopen Claim Room' })
  async prepareClaimResubmit(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
  ) {
    this.assertEnabled();
    await this.service.prepareClaimResubmit(caseId, this.tenantId(req));
    return { status: 'ok' };
  }
}
