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
import { RemittanceIngestDto } from '../dto/ingest-remittance.dto';
import { RemittanceWorklistQueryDto } from '../dto/remittance-worklist.dto';
import { ReconciliationService } from '../reconciliation.service';
import { ReconciliationExceptionFilter } from '../filters/recon-exception.filter';
import { resolveTenant } from './tenant-resolver';

@ApiTags('reconciliation-remittances')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class RemittancesController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get(['remittances', 'reconciliation'])
  worklist(
    @Query() query: RemittanceWorklistQueryDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getRemittanceWorklist(resolveTenant(this.tenancy, tenantHeader), query);
  }

  @Get(['remittances/:remittanceId', 'reconciliation/remittances/:remittanceId'])
  getRemittance(
    @Param('remittanceId') remittanceId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getRemittanceDetail(remittanceId, resolveTenant(this.tenancy, tenantHeader));
  }

  @Post(['remittances/ingest', 'reconciliation/remittances'])
  ingest(
    @Body() dto: RemittanceIngestDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.ingestRemittance(dto, resolveTenant(this.tenancy, tenantHeader));
  }
}
