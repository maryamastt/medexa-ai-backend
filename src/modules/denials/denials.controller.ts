import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { DenialsService } from './denials.service';

@ApiTags('denials')
@ApiBearerAuth()
@Controller(['denials', 'api/denials'])
export class DenialsController {
  constructor(private readonly service: DenialsService) {}

  @Get('status')
  @ApiOperation({ summary: 'Get denials module health' })
  status() {
    return this.service.status();
  }

  @Get()
  @ApiOperation({ summary: 'List Denials & Appeals Worklist' })
  async listDenials(@Headers('x-tenant-id') tenantHeader?: string) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.listDenials(tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get Denial Details' })
  @ApiParam({ name: 'id', description: 'Denial ID or claim reference' })
  async getDenial(@Param('id') id: string, @Headers('x-tenant-id') tenantHeader?: string) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.getDenialById(id, tenantId);
  }

  @Post(':id/resolve')
  @ApiOperation({ summary: 'Resolve Denial Case (Won / Lost)' })
  @ApiParam({ name: 'id', description: 'Denial ID or claim reference' })
  async resolveDenial(
    @Param('id') id: string,
    @Body() body: { outcome: 'won' | 'lost' },
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.resolveDenial(id, body.outcome, tenantId);
  }

  @Post(':id/transition')
  @ApiOperation({ summary: 'Transition Denial Case State' })
  @ApiParam({ name: 'id', description: 'Denial ID or claim reference' })
  async transitionDenial(
    @Param('id') id: string,
    @Body() body: { status: string; reason?: string },
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = tenantHeader ?? 'tenant-default';
    return this.service.transitionDenial(id, body.status, body.reason, tenantId);
  }
}

