import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId, isUuid } from '../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../accounts/accounts.service';
import { RcmPipelineHandoffService } from './rcm-pipeline-handoff.service';

@ApiTags('rcm-pipeline')
@Controller()
export class RcmPipelineHandoffController {
  constructor(
    private readonly handoff: RcmPipelineHandoffService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string {
    const resolved =
      currentTenantId() ??
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      getProductionFallbackTenantId();
    if (!resolved) {
      throw new BadRequestException('Tenant context is required.');
    }
    return resolved;
  }

  @Post('cases/:caseId/rcm-pipeline-handoff/retry')
  @HttpCode(200)
  @RequirePermission('preauth:approve')
  @ApiOperation({ summary: 'WP-31: Idempotent retry of clinical→revenue pipeline handoff' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  retry(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    const actorId = (user.id ?? '').trim();
    if (!isUuid(actorId)) {
      throw new BadRequestException('A valid AppUser id is required.');
    }
    return this.handoff.retryHandoff({
      tenantId: this.tenantId(req),
      caseId,
      actorId,
    });
  }
}
