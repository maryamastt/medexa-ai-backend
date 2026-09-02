import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { resolveRequestTenantId } from '../../common/tenancy/tenant-context';
import {
  makeDomainEvent,
  type VisitRegisteredPayload,
} from '../../common/contracts/domain-events';
import { EventBridgeClientService } from '../../infrastructure/events/eventbridge.client';
import { EligibilityError } from '../eligibility/eligibility.error';
import { EligibilityService } from '../eligibility/eligibility.service';
import { AuthenticatedUser } from '../eligibility/eligibility.types';
import { CreateVisitDto } from './dto/create-visit.dto';
import { mapVisit, VisitService } from './visit.service';
import { VisitIdempotencyStore } from './services/visit-idempotency.store';

@ApiTags('visits')
@Controller()
export class VisitsController {
  constructor(
    private readonly visits: VisitService,
    private readonly eligibility: EligibilityService,
    private readonly idempotency: VisitIdempotencyStore,
    private readonly events: EventBridgeClientService,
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
  @RequirePermission('visits:write')
  @Audit('visit.register')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async create(
    @Body() input: CreateVisitDto,
    @CurrentUser() user: AuthenticatedUser,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-eligibility-scenario') scenario?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const tenantId = resolveRequestTenantId({ userTenantId: tenant?.id, headerTenant: tenantHeader });

    if (idempotencyKey) {
      const hash = this.idempotency.bodyHash(input);
      const existing = await this.idempotency.lookup(tenantId, idempotencyKey);
      if (existing) {
        if (existing.bodyHash !== hash) {
          throw new EligibilityError(
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency-Key was reused with a different request body.',
            409,
          );
        }
        const visit = await this.visits.get(tenantId, existing.visitId);
        response.status(200);
        return { ...visit, reused: true, idempotentReplay: true };
      }
    }

    const result = await this.visits.create(tenantId, user.id, input);
    if (idempotencyKey && !result.reused) {
      await this.idempotency.save(
        tenantId,
        idempotencyKey,
        this.idempotency.bodyHash(input),
        result.visit.id,
      );
    }

    if (!result.reused) {
      const payload: VisitRegisteredPayload = {
        visitId: result.visit.id,
        patientId: result.visit.patientId,
        facilityId: result.visit.facilityId,
        department: result.visit.department,
        visitType: result.visit.visitType,
        coverageId: result.visit.coverageId,
        selfPay: input.selfPay === true,
      };
      const event = makeDomainEvent('visit.registered', tenantId, payload);
      await this.events.putEvent('visit.registered', event as unknown as Record<string, unknown>);
    }

    const data = { ...mapVisit(result.visit), reused: result.reused };
    const eligibilityOperation = result.visit.coverageId
      ? result.reused
        ? { ...(await this.eligibility.current(tenantId, result.visit.id)), idempotentReplay: true }
        : await this.eligibility.run(tenantId, result.visit.id, user, scenario)
      : null;
    response.status(result.reused ? 200 : 201);
    return {
      ...data,
      eligibilityOperation,
      ...(eligibilityOperation?.outcome ? { eligibilityState: eligibilityOperation.outcome } : {}),
    };
  }
}
