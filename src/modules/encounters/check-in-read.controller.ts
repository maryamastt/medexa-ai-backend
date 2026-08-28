import { Controller, Get, Headers, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { resolveRequestTenantId } from '../../common/tenancy/tenant-context';
import { CheckInReadService } from './check-in-read.service';
import { CoverageListQueryDto, FacilityListQueryDto } from './dto/check-in-read.dto';

@ApiTags('check-in')
@Controller()
@RequirePermission('eligibility:read')
export class CheckInReadController {
  constructor(private readonly service: CheckInReadService) {}

  @Get('facilities')
  listFacilities(
    @Query() query: FacilityListQueryDto,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });
    const active = query.active === undefined ? undefined : query.active === 'true';
    return this.service.listFacilities(tenantId, active);
  }

  @Get('coverages')
  listCoverages(
    @Query() query: CoverageListQueryDto,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });
    return this.service.listCoverages(tenantId, query.patientId);
  }
}
