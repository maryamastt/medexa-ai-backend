import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { EligibilityService } from '../eligibility/eligibility.service';
import { AuthenticatedUser } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { EncountersService, mapVisit } from './encounters.service';

@ApiTags('visits')
@Controller()
export class EncountersController {
  constructor(private readonly service: EncountersService, private readonly eligibility: EligibilityService) {}

  @Get('encounters/status') status() { return this.service.status(); }

  @Get('visits')
  @RequirePermission('eligibility:read')
  list(@CurrentTenant() tenant: { id: string }) { return this.service.list(tenant.id); }

  @Get('visits/:visitId')
  @RequirePermission('eligibility:read')
  get(@Param('visitId') visitId: string, @CurrentTenant() tenant: { id: string }) { return this.service.get(tenant.id, visitId); }

  @Post('visits')
  @RequirePermission('eligibility:run')
  async create(
    @Body() input: CreateVisitDto,
    @CurrentTenant() tenant: { id: string },
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-eligibility-scenario') scenario: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.service.create(tenant.id, user.id, input);
    const data = { ...mapVisit(result.visit), reused: result.reused };
    const eligibilityOperation = result.visit.coverageId
      ? result.reused
        ? { ...(await this.eligibility.current(tenant.id, result.visit.id)), idempotentReplay: true }
        : await this.eligibility.run(tenant.id, result.visit.id, user, scenario)
      : null;
    response.status(result.reused ? 200 : 201);
    return { ...data, eligibilityOperation, eligibilityState: eligibilityOperation?.outcome ?? result.visit.eligibilityState };
  }
}
