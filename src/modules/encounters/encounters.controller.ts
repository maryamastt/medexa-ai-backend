import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import {
  CreateEncounterDto,
  ReplaceDiagnosesDto,
  ReplaceServiceLinesDto,
  UpdateEncounterDto,
} from './dto/encounter.dto';
import { EncountersService } from './encounters.service';

@ApiTags('encounters')
@Controller('encounters')
export class EncountersController {
  constructor(
    private readonly service: EncountersService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string | undefined {
    return (
      currentTenantId() ??
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      getProductionFallbackTenantId() ??
      undefined
    );
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create encounter (WP-24)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  create(
    @Body() body: CreateEncounterDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.create(body, this.tenantId(req), actor ?? 'system', idempotencyKey);
  }

  @Get()
  @ApiOperation({ summary: 'List encounters (WP-24)' })
  list(
    @Req() req: Request,
    @Query('patientId') patientId?: string,
    @Query('class') encounterClass?: string,
    @Query('facilityId') facilityId?: string,
    @Query('status') status?: 'OPEN' | 'ATTESTED',
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.service.list(this.tenantId(req), {
      patientId,
      class: encounterClass,
      facilityId,
      status,
      from,
      to,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Get(':encounterId')
  @ApiOperation({ summary: 'Get encounter with diagnoses, lines, docs (WP-24)' })
  getOne(@Param('encounterId', ParseUUIDPipe) encounterId: string, @Req() req: Request) {
    return this.service.getOne(encounterId, this.tenantId(req));
  }

  @Patch(':encounterId')
  @ApiOperation({ summary: 'Patch encounter header fields (WP-24)' })
  @ApiHeader({ name: 'If-Match', required: true })
  patch(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: UpdateEncounterDto,
    @Req() req: Request,
    @Headers('if-match') ifMatch?: string,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.patch(encounterId, body, this.tenantId(req), actor ?? 'system', ifMatch);
  }

  @Put(':encounterId/diagnoses')
  @ApiOperation({ summary: 'Replace diagnoses set (WP-24)' })
  @ApiHeader({ name: 'If-Match', required: true })
  replaceDiagnoses(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: ReplaceDiagnosesDto,
    @Req() req: Request,
    @Headers('if-match') ifMatch?: string,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.replaceDiagnoses(
      encounterId,
      body,
      this.tenantId(req),
      actor ?? 'system',
      ifMatch,
    );
  }

  @Put(':encounterId/service-lines')
  @ApiOperation({ summary: 'Replace service lines set (WP-24)' })
  @ApiHeader({ name: 'If-Match', required: true })
  replaceServiceLines(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: ReplaceServiceLinesDto,
    @Req() req: Request,
    @Headers('if-match') ifMatch?: string,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.replaceServiceLines(
      encounterId,
      body,
      this.tenantId(req),
      actor ?? 'system',
      ifMatch,
    );
  }
}
