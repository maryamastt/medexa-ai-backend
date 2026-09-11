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
import { ResolveExceptionDto } from '../dto/resolve-exception.dto';
import { ReconciliationService } from '../reconciliation.service';
import { ReconciliationExceptionFilter } from '../filters/recon-exception.filter';
import { resolveTenant } from './tenant-resolver';

@ApiTags('reconciliation-exceptions')
@Controller()
@UseFilters(ReconciliationExceptionFilter)
export class ExceptionsController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get(['cases/:claimId/reconciliation/exceptions', 'claim/:claimId/reconciliation/exceptions'])
  listExceptions(
    @Param('claimId') claimId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    return this.service.getExceptions(claimId, resolveTenant(this.tenancy, tenantHeader));
  }

  @Post(['cases/:claimId/reconciliation/exceptions/:exceptionId/resolve', 'claim/:claimId/reconciliation/exceptions/:exceptionId/resolve'])
  resolveException(
    @Param('claimId') claimId: string,
    @Param('exceptionId') exceptionId: string,
    @Body() dto: ResolveExceptionDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-sub') userSub?: string,
  ) {
    return this.service.resolveException(
      claimId,
      exceptionId,
      dto,
      resolveTenant(this.tenancy, tenantHeader),
      userSub ?? 'user-reviewer',
    );
  }
}
