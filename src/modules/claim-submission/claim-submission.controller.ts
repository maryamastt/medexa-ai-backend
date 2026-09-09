import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { ClaimSubmissionService } from './claim-submission.service';

@ApiTags('claim-submission')
@Controller('cases/:caseId/submission')
export class ClaimSubmissionController {
  constructor(
    private readonly service: ClaimSubmissionService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string | undefined {
    return (
      currentTenantId() ??
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      getProductionFallbackTenantId() ??
      undefined
    );
  }

  @Get('scrub')
  @ApiOperation({ summary: 'GET last persisted ScrubResult (WP-72)' })
  getScrub(@Param('caseId', ParseUUIDPipe) caseId: string, @Req() req: Request) {
    return this.service.getScrubResult(caseId, this.tenantId(req));
  }

  @Post('scrub')
  @HttpCode(200)
  @ApiOperation({ summary: 'POST run BRVR scrub (WP-72)' })
  postScrub(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.runScrub(caseId, actor ?? 'system', this.tenantId(req));
  }

  @Get('preview')
  @ApiOperation({ summary: 'GET Claim.Submission XML preview (WP-73)' })
  async getPreview(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('accept') accept?: string,
  ) {
    const { xml, submission, generatedAt } = await this.service.previewClaimSubmissionXml(
      caseId,
      this.tenantId(req),
    );

    if (accept?.includes('application/json')) {
      return res.json({
        xml,
        generatedAt: generatedAt.toISOString(),
        dispositionFlag: submission.dispositionFlag,
      });
    }

    return res.type('application/xml').send(xml);
  }

  @Get()
  @ApiOperation({ summary: 'GET current Submission (WP-75/76/77/78)' })
  getSubmission(@Param('caseId', ParseUUIDPipe) caseId: string, @Req() req: Request) {
    return this.service.getSubmission(caseId, this.tenantId(req));
  }

  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'POST assemble, scrub, sign, transmit (WP-75)' })
  postSubmission(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.submit(caseId, actor ?? 'system', this.tenantId(req));
  }

  @Post('resubmit')
  @HttpCode(202)
  @ApiOperation({ summary: 'POST resubmit a Rejected claim (WP-78)' })
  postResubmit(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Body() body: { resubmissionType?: string; comment?: string; attachmentDocumentId?: string },
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.resubmit(caseId, body ?? {}, actor ?? 'system', this.tenantId(req));
  }

  @Get('attempts')
  @ApiOperation({ summary: 'GET transmission attempts (WP-78)' })
  getAttempts(@Param('caseId', ParseUUIDPipe) caseId: string, @Req() req: Request) {
    return this.service.getAttempts(caseId, this.tenantId(req));
  }

  @Post('acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'POST capture DHPO acknowledgement (WP-76) — FE poll/simulate' })
  async postAcknowledge(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Headers('x-actor') actor?: string,
  ) {
    await this.service.captureAcknowledgement(caseId, actor ?? 'system', this.tenantId(req));
    return this.service.getSubmission(caseId, this.tenantId(req));
  }

  @Post('reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'POST capture DHPO rejection (WP-77) — FE poll/simulate' })
  async postReject(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @Headers('x-actor') actor?: string,
  ) {
    await this.service.captureRejection(caseId, actor ?? 'system', this.tenantId(req));
    return this.service.getSubmission(caseId, this.tenantId(req));
  }
}

@ApiTags('claim-submission')
@Controller('claim-submission')
export class ClaimSubmissionStatusController {
  constructor(private readonly service: ClaimSubmissionService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
