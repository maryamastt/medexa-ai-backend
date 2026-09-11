import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { PatientIngestDto } from './dto/patient-ingest.dto';
import { PatientLookupDto, PatientReidentifyDto } from './dto/patient-lookup.dto';
import { PatientsService } from './patients.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { CheckInReadService } from '../encounters/check-in-read.service';
import { ContinuityOfCareService } from '../encounters/services/continuity-of-care.service';
import { ListPriorNotesQueryDto } from '../encounters/dto/list-prior-notes.query.dto';
import {
  currentTenantId,
  getProductionFallbackTenantId,
  resolveRequestTenantId,
} from '../../common/tenancy/tenant-context';

@ApiTags('patients')
@Controller()
export class PatientsController {
  constructor(
    private readonly service: PatientsService,
    private readonly checkInReads: CheckInReadService,
    private readonly continuity: ContinuityOfCareService,
  ) {}

  private resolveTenant(tenantHeader?: string): string {
    const tid = currentTenantId() ?? tenantHeader ?? getProductionFallbackTenantId();
    if (!tid) {
      throw new ForbiddenException('tenant context required');
    }
    return tid;
  }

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
    const tenantId = this.resolveTenant(tenantHeader);
    const actor = userHeader ?? 'system';
    return this.service.ingestPatient(dto, tenantId, actor);
  }

  @Get(['patients', 'api/patients'])
  @ApiOperation({ summary: 'List Patients in Tenant Context' })
  async listPatients(@Headers('x-tenant-id') tenantHeader?: string) {
    const tenantId = this.resolveTenant(tenantHeader);
    const data = await this.service.listPatients(tenantId);
    return { data, nextCursor: null, hasMore: false };
  }

  @Get('patients/all-claims')
  @ApiOperation({
    summary: 'List tenant patients as claim-level rows, including patients with no claim',
  })
  async listAllClaims(@Headers('x-tenant-id') tenantHeader?: string) {
    const tenantId = this.resolveTenant(tenantHeader);
    const data = await this.service.listAllClaims(tenantId);
    return { data, nextCursor: null, hasMore: false };
  }

  @Post(['patients/lookup', 'api/patients/lookup'])
  @HttpCode(HttpStatus.OK)
  @RequirePermission('eligibility:read')
  @ApiOperation({
    summary: 'Lookup Patient by Emirates ID or Token',
    description: 'Performs blind hash lookup without decrypting PHI at rest.',
  })
  async lookupPatient(
    @Body() dto: PatientLookupDto,
    @CurrentTenant() tenant: { id: string } | undefined,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = resolveRequestTenantId({
      userTenantId: tenant?.id,
      headerTenant: tenantHeader,
    });
    try {
      const patient = await this.service.lookupPatient(dto, tenantId);
      return {
        ...patient,
        name: { text: patient.fullName },
        birthDate: patient.dateOfBirth,
        gender: patient.gender ?? 'UNKNOWN',
      };
    } catch (error) {
      const prismaMeta =
        error instanceof Prisma.PrismaClientKnownRequestError
          ? (error.meta as
              | {
                  modelName?: unknown;
                  driverAdapterError?: { cause?: { column?: unknown } };
                }
              | undefined)
          : undefined;
      const missingCompactEmiratesIdColumn =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2022' &&
        prismaMeta?.modelName === 'Patient' &&
        prismaMeta.driverAdapterError?.cause?.column === 'patient.emirates_id';
      if (
        !dto.value ||
        (!(error instanceof NotFoundException) &&
          !missingCompactEmiratesIdColumn)
      ) {
        throw error;
      }
      return this.checkInReads.lookupPatientByEmiratesId(tenantId, dto.value);
    }
  }

  @Get(['patients/:patientId/notes', 'api/patients/:patientId/notes'])
  @RequirePermission('notes:read')
  @ApiOperation({
    summary: 'WP-176: List prior signed consultation notes for continuity of care',
    description:
      'Returns newest-first signed CONSULTATION notes only (drafts and SOAP notes excluded). Every access is audited.',
  })
  @ApiParam({ name: 'patientId', format: 'uuid' })
  async listPriorNotes(
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Query() query: ListPriorNotesQueryDto,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Headers('x-user-id') userHeader?: string,
  ) {
    const tenantId = this.resolveTenant(tenantHeader);
    const actor = userHeader ?? 'clinician';
    return this.continuity.listPriorSignedNotes({
      tenantId,
      patientId,
      actor,
      query,
    });
  }

  @Get(['patients/:id', 'api/patients/:id'])
  @ApiOperation({ summary: 'Retrieve Patient by ID' })
  @ApiParam({ name: 'id', description: 'Patient UUID' })
  async getPatient(
    @Param('id') id: string,
    @Headers('x-tenant-id') tenantHeader?: string,
  ) {
    const tenantId = this.resolveTenant(tenantHeader);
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
    const tenantId = this.resolveTenant(tenantHeader);
    const actor = userHeader ?? 'clinician';
    return this.service.reidentifyPatient(id, dto, tenantId, actor);
  }
}
