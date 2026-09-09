import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TenancyService } from '../../../common/tenancy/tenancy.service';
import { ResolveVarianceDto } from '../dto/resolve-variance.dto';
import { ReconciliationService } from '../reconciliation.service';
import { ReconciliationExceptionFilter } from '../filters/recon-exception.filter';
import { resolveTenant } from './tenant-resolver';

@ApiTags('reconciliation-variances')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class VariancesController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get(['variances', 'reconciliation/variances'])
  listVariances(@Headers('x-tenant-id') tenantHeader?: string) {
    return this.service.listVariances(resolveTenant(this.tenancy, tenantHeader));
  }

  @Post(['variances/:varianceId/resolve', 'reconciliation/variances/:varianceId/resolve'])
  resolveVarianceById(
    @Param('varianceId') varianceId: string,
    @Body() dto: ResolveVarianceDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveVariance(
      varianceId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }
}
