import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { PatientIngestDto } from './dto/patient-ingest.dto';
import { PatientLookupDto, PatientReidentifyDto } from './dto/patient-lookup.dto';
import { PatientsService } from './patients.service';
import { currentTenantId } from '../../common/tenancy/tenant-context';

@ApiTags('patients')
@ApiBearerAuth()
@Controller()
export class PatientsController {
  constructor(private readonly service: PatientsService) {}

  @Post(['patients', 'api/patients'])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ingest Patient Demographics & Identity (WP-22)',
    description:
      'Ingests patient demographic and 15-digit Emirates ID data into tenant-scoped canonical store with envelope encryption and blind hashing.',
  })
  @ApiResponse({ status: 201, description: 'Patient record created' })
  @ApiResponse({ status: 409, description: 'Duplicate Emirates ID in tenant' })
  @ApiResponse({ status: 422, description: 'Invalid Emirates ID format or birth date' })
  async ingestPatient(
    @Body() dto: PatientIngestDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userHeader?: string,
  ) {
    const tenantId = currentTenantId() ?? tenantHeader ?? 'tenant-default';
    const actor = userHeader ?? 'system';
    return this.service.ingestPatient(dto, tenantId, actor);
  }

  @Get(['patients', 'api/patients'])
  @ApiOperation({ summary: 'List Patients in Tenant Context' })
  async listPatients(@Headers('x-tenant-id') tenantHeader?: string) {
    const tenantId = currentTenantId() ?? tenantHeader ?? 'tenant-default';
    const data = await this.service.listPatients(tenantId);
    return { data, nextCursor: null, hasMore: false };
  }

  @Post(['patients/lookup', 'api/patients/lookup'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Lookup Patient by Emirates ID or Token',
    description: 'Performs blind hash lookup without decrypting PHI at rest.',
  })
  async lookupPatient(
    @Body() dto: PatientLookupDto,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = currentTenantId() ?? tenantHeader ?? 'tenant-default';
    return this.service.lookupPatient(dto, tenantId);
  }

  @Get(['patients/:id', 'api/patients/:id'])
  @ApiOperation({ summary: 'Retrieve Patient by ID' })
  @ApiParam({ name: 'id', description: 'Patient UUID' })
  async getPatient(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = currentTenantId() ?? tenantHeader ?? 'tenant-default';
    return this.service.getPatientById(id, tenantId);
  }

  @Post(['patients/:id/reidentify', 'api/patients/:id/reidentify'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Audited Re-identification of Patient PHI',
    description: 'Requires justified clinical/operational purpose; logs cryptographic audit event.',
  })
  async reidentifyPatient(
    @Param('id') id: string,
    @Body() dto: PatientReidentifyDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userHeader?: string,
  ) {
    const tenantId = currentTenantId() ?? tenantHeader ?? 'tenant-default';
    const actor = userHeader ?? 'clinician';
    return this.service.reidentifyPatient(id, dto, tenantId, actor);
  }
}
