import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { resolveRequestTenantId } from '../../common/tenancy/tenant-context';
import { EligibilityService } from '../eligibility/eligibility.service';
import { presentEligibilityResult } from '../eligibility/eligibility.presenter';
import { AuthenticatedUser } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { CreateServiceOrderDto } from './dto/create-service-order.dto';
import { mapVisit, VisitService } from './visit.service';
import { ServiceOrderService } from './services/service-order.service';

@ApiTags('visits')
@Controller()
export class VisitsController {
  constructor(
    private readonly visits: VisitService,
    private readonly eligibility: EligibilityService,
    private readonly serviceOrders: ServiceOrderService,
  ) {}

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

  /**
   * Place a service order on a visit — the WP-173 subject of pre-authorization.
   *
   * Scoped `clinical:write` rather than an eligibility permission: ordering a
   * service is a clinical act, and the desk that runs eligibility is not
   * necessarily the one that orders. The order is created held, with its
   * requirement undetermined; `POST /orders/{id}/authorization/assess` decides.
   */
  @Post('visits/:visitId/service-orders')
  @RequirePermission('clinical:write')
  @ApiOperation({
    summary: 'Place a service order on a visit (WP-173)',
    description:
      'The order is created BLOCKED with authRequirement UnableToDetermine. ' +
      'Neither is a decision — Step 1 determines the requirement from the ' +
      'policy table once the order exists.',
  })
  async createServiceOrder(
    @Param('visitId') visitId: string,
    @Body() input: CreateServiceOrderDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({
      userTenantId: tenant?.id,
      headerTenant: tenantHeader,
    });
    const order = await this.serviceOrders.create(tenantId, visitId, user.id, input);
    response.status(201);
    return order;
  }
}
