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
import { TenancyService } from '../../../common/tenancy/tenancy.service';
import { ReconciliationService } from '../reconciliation.service';
import { ReconciliationExceptionFilter } from '../filters/recon-exception.filter';
import { resolveTenant } from './tenant-resolver';

@ApiTags('reconciliation-ops')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class ReconciliationOpsController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get('reconciliation/status')
  moduleStatus() {
    return this.service.status();
  }

  @Get(['reconciliation/trust', 'reconciliation/trust/cells'])
  trustCells(@Headers('x-tenant-id') tenantHeader?: string) {
    return this.service.listTrustCells(resolveTenant(this.tenancy, tenantHeader));
  }

  @Get('reconciliation/divergences')
  listDivergences(
    @Query('status') status?: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.listDivergences(resolveTenant(this.tenancy, tenantHeader), status);
  }

  @Get('reconciliation/divergences/:id')
  getDivergence(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getDivergence(resolveTenant(this.tenancy, tenantHeader), id);
  }

  @Post('reconciliation/divergences/:id/resolve')
  resolveDivergence(
    @Param('id') id: string,
    @Body() body: { category?: string; notes?: string; reasonCategory?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveDivergence(
      resolveTenant(this.tenancy, tenantHeader),
      id,
      {
        category: String(body.category ?? body.reasonCategory ?? ''),
        notes: String(body.notes ?? ''),
      },
      userSub ?? 'user-reviewer',
    );
  }

  @Get(['reconciliation/learning', 'reconciliation/learning-feed'])
  learningFeed(
    @Query('limit') limit?: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const n = limit ? Number(limit) : 50;
    return this.service.listLearningEvents(
      resolveTenant(this.tenancy, tenantHeader),
      Number.isFinite(n) ? n : 50,
    );
  }
}
