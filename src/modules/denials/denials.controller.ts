import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { DenialsService } from './denials.service';
import { ResolveDenialDto } from './dto/resolve-denial.dto';
import { TransitionDenialDto } from './dto/transition-denial.dto';

@ApiTags('denials')
@Controller('denials')
export class DenialsController {
  constructor(
    private readonly service: DenialsService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Denials module status' })
  status() {
    return this.service.status();
  }

  @Get()
  @ApiOperation({ summary: 'List denial cases (tenant-scoped, last 200)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async list(@Headers() headers: Record<string, string | string[] | undefined>) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      undefined;
    return this.service.list(tenantId);
  }

  @Post(':id/resolve')
  @ApiOperation({ summary: 'Resolve denial as won|lost' })
  @ApiBody({ type: ResolveDenialDto })
  async resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveDenialDto,
    @Headers('x-actor-id') actorId?: string,
  ) {
    return this.service.resolveDenial({
      denialId: id,
      outcome: body.outcome,
      actorId: actorId || null,
    });
  }

  @Post(':id/transition')
  @ApiOperation({ summary: 'Transition denial case status (state machine)' })
  @ApiBody({ type: TransitionDenialDto })
  async transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TransitionDenialDto,
    @Headers('x-actor-id') actorId?: string,
    @Headers('x-actor-name') actorName?: string,
  ) {
    const denial = await this.service.transitionState({
      denialCaseId: id,
      newStatus: body.status,
      actorId: actorId || null,
      actorName: actorName || null,
      reason: body.reason ?? null,
    });
    return this.service.serializeDenial(denial);
  }
}
