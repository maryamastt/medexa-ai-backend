import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { RecoveryService } from './services/recovery.service';
import { CreateHicalDto } from './dto/create-hical.dto';

@ApiTags('hical')
@Controller()
export class HicalController {
  constructor(
    private readonly recoveryService: RecoveryService,
    private readonly tenancy: TenancyService,
  ) {}

  @Post('denials/:denialId/hical')
  @ApiOperation({ summary: 'Generate mandatory HICAL report for a denial case under Law 11/2013 (WP-94)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: CreateHicalDto, required: false })
  async generateHicalForDenial(
    @Param('denialId', ParseUUIDPipe) denialId: string,
    @Body() body: CreateHicalDto = {},
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.recoveryService.generateHicalReport(
      tenantId,
      { ...body, denialCaseId: denialId },
      actorId || 'system',
    );
  }

  @Post('hical/:reportId/file')
  @ApiOperation({ summary: 'File mandatory HICAL report with DHIC (WP-94)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  async fileHical(
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.recoveryService.fileHicalReport(tenantId, reportId, actorId || 'system');
  }
}
