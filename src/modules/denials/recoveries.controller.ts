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
import { RecoveryService } from './services/recovery.service';
import { CreateRecoveryDto } from './dto/create-recovery.dto';
import { RespondRecoveryDto } from './dto/respond-recovery.dto';

@ApiTags('recoveries')
@Controller('recoveries')
export class RecoveriesController {
  constructor(
    private readonly service: RecoveryService,
    private readonly tenancy: TenancyService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Open a clawback / subrogation recovery case (WP-96)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: CreateRecoveryDto })
  async createRecovery(
    @Body() body: CreateRecoveryDto,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.createRecoveryCase(tenantId, body, actorId || 'system');
  }

  @Get()
  @ApiOperation({ summary: 'List clawback and subrogation recovery cases (WP-96)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async listRecoveries(@Headers() headers: Record<string, string | string[] | undefined>) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.listRecoveryCases(tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get recovery case by ID (WP-96)' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getRecoveryCaseById(id);
  }

  @Post(':id/respond')
  @ApiOperation({ summary: 'Contest or accept a payer clawback / subrogation demand (WP-96)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: RespondRecoveryDto })
  async respondToRecovery(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RespondRecoveryDto,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.respondToRecovery(tenantId, id, body, actorId || 'system');
  }
}
