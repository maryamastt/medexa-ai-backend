import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { CreateEncounterDocumentDto } from './dto/create-document.dto';
import { DocumentsService } from './documents.service';

@ApiTags('documents')
@Controller('encounters/:encounterId/documents')
export class DocumentsController {
  constructor(
    private readonly service: DocumentsService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string | undefined {
    return (
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      undefined
    );
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create supporting document upload slot (WP-25)' })
  create(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: CreateEncounterDocumentDto,
    @Req() req: Request,
    @Headers('x-actor') actor?: string,
  ) {
    return this.service.createUploadSlot(
      encounterId,
      body,
      this.tenantId(req),
      actor ?? 'system',
    );
  }

  @Get()
  @ApiOperation({ summary: 'List encounter document metadata (WP-25)' })
  list(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Req() req: Request,
  ) {
    return this.service.listForEncounter(encounterId, this.tenantId(req));
  }
}
