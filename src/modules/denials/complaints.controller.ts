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
import { ComplaintsService } from './services/complaints.service';
import { CreateComplaintDto } from './dto/create-complaint.dto';
import { EscalateComplaintDto } from './dto/escalate-complaint.dto';

@ApiTags('complaints')
@Controller('complaints')
export class ComplaintsController {
  constructor(
    private readonly service: ComplaintsService,
    private readonly tenancy: TenancyService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Open a complaint / grievance against a payer (WP-95)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: CreateComplaintDto })
  async createComplaint(
    @Body() body: CreateComplaintDto,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.createComplaint(tenantId, body, actorId || 'system');
  }

  @Post(':id/escalate')
  @ApiOperation({ summary: 'Escalate complaint to formal DHIC grievance (WP-95)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiHeader({ name: 'x-actor-id', required: false })
  @ApiBody({ type: EscalateComplaintDto, required: false })
  async escalateComplaint(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EscalateComplaintDto,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Headers('x-actor-id') actorId?: string,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.escalateToGrievance(tenantId, id, body, actorId || 'system');
  }

  @Get()
  @ApiOperation({ summary: 'List tenant complaints (WP-95)' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async listComplaints(@Headers() headers: Record<string, string | string[] | undefined>) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId() ??
      '00000000-0000-0000-0000-000000000001';

    return this.service.listComplaints(tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get complaint details by ID (WP-95)' })
  async getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getComplaintById(id);
  }
}
