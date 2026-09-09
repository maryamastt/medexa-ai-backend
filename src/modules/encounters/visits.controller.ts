import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { resolveRequestTenantId } from '../../common/tenancy/tenant-context';
import { EligibilityService } from '../eligibility/eligibility.service';
import { presentEligibilityResult } from '../eligibility/eligibility.presenter';
import { AuthenticatedUser } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { mapVisit, VisitService } from './visit.service';

@ApiTags('visits')
@Controller()
export class VisitsController {
  constructor(private readonly visits: VisitService, private readonly eligibility: EligibilityService) {}

  @Get('visits')
  @RequirePermission('eligibility:read')
  list(
    @CurrentTenant() tenant: { id: string } | undefined,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });
    return this.visits.list(tenantId);
  }

  @Get('visits/:visitId')
  @RequirePermission('eligibility:read')
  get(
    @Param('visitId') visitId: string,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });
    return this.visits.get(tenantId, visitId);
  }

  @Post('visits')
  @RequirePermission('eligibility:run')
  async create(
    @Body() input: CreateVisitDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-eligibility-scenario') scenario?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });
    const result = await this.visits.create(tenantId, user.id, input);
    const data = { ...mapVisit(result.visit), reused: result.reused };
    const eligibilityOperation = result.visit.coverageId
      ? result.reused
        ? { ...(await this.eligibility.current(tenantId, result.visit.id)), idempotentReplay: true }
        : await this.eligibility.run(tenantId, result.visit.id, user, scenario)
      : null;
    response.status(result.reused ? 200 : 201);
    return {
      ...data,
      eligibilityOperation: eligibilityOperation
        ? {
            ...presentEligibilityResult(eligibilityOperation),
            idempotentReplay: eligibilityOperation.idempotentReplay,
          }
        : null,
      ...(eligibilityOperation?.outcome ? { eligibilityState: eligibilityOperation.outcome } : {}),
    };
  }
}
