import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { CheckInReadService } from './check-in-read.service';
import { CoverageListQueryDto, FacilityListQueryDto } from './dto/check-in-read.dto';

@ApiTags('check-in')
@Controller()
@RequirePermission('eligibility:read')
export class CheckInReadController {
  constructor(private readonly service: CheckInReadService) {}

  @Get('facilities')
  listFacilities(
    @CurrentTenant() tenant: { id: string },
    @Query() query: FacilityListQueryDto,
  ) {
    const active = query.active === undefined ? undefined : query.active === 'true';
    return this.service.listFacilities(tenant.id, active);
  }

  @Get('coverages')
  listCoverages(
    @CurrentTenant() tenant: { id: string },
    @Query() query: CoverageListQueryDto,
  ) {
    return this.service.listCoverages(tenant.id, query.patientId);
  }
}
