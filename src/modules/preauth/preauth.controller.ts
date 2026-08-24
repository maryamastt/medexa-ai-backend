import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { PreauthService } from './preauth.service';

interface TenantContext {
  id: string;
}

@ApiTags('preauth')
@Controller('preauth')
export class PreauthController {
  constructor(private readonly service: PreauthService) {}

  @Get('status')
  status() {
    return this.service.status();
  }

  @Post('evaluate')
  @RequirePermission('rules:read')
  evaluate(
    @Body()
    body: {
      payer?: string;
      facts?: Record<string, unknown>;
      serviceDate: string;
      includeAdmission?: boolean;
    },
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.service.evaluate({
      tenantId: tenant?.id ?? null,
      payer: body.payer,
      facts: body.facts ?? {},
      serviceDate: body.serviceDate,
      includeAdmission: body.includeAdmission,
    });
  }
}
