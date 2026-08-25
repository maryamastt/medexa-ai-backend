import { Body, Controller, Get, Headers, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { currentTenantId } from '../../common/tenancy/tenant-context';
import { RemittanceIngestDto } from './dto/ingest-remittance.dto';
import { RemittanceWorklistQueryDto } from './dto/remittance-worklist.dto';
import { ReconciliationService } from './reconciliation.service';

@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller()
export class ReconciliationController {
  constructor(private readonly service: ReconciliationService) {}

  private tenant(header?: string): string {
    return currentTenantId() ?? header ?? 'tenant-default';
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
}
