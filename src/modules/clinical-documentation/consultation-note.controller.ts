import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../accounts/accounts.service';
import { ConsultationNoteService } from './consultation-note.service';
import { ConsultationNoteSigningService } from './services/consultation-note-signing.service';
import { RcmPipelineHandoffService } from '../rcm-pipeline/rcm-pipeline-handoff.service';
import { CreateConsultationNoteDto } from './dto/create-consultation-note.dto';
import { UpdateNoteSectionDto } from './dto/update-note-section.dto';
import { isLegalNoteSection } from './consultation-note.constants';

@ApiTags('clinical-documentation')
@Controller()
export class ConsultationNoteController {
  constructor(
    private readonly notes: ConsultationNoteService,
    private readonly signing: ConsultationNoteSigningService,
    private readonly rcmHandoff: RcmPipelineHandoffService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string {
    const resolved =
      currentTenantId() ??
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      getProductionFallbackTenantId();
    if (!resolved) {
      throw new BadRequestException('Tenant context is required.');
    }
    return resolved;
  }

  @Post('encounters/:encounterId/consultation-notes')
  @HttpCode(201)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-170: Create or reuse draft legal consultation note' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  createForEncounter(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: CreateConsultationNoteDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.notes.createForEncounter(this.tenantId(req), encounterId, user, body);
  }

  @Get('consultation-notes/:noteId')
  @ApiOperation({ summary: 'WP-170: Get legal consultation note with section states' })
  getNote(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Req() req: Request,
  ) {
    return this.notes.getNote(this.tenantId(req), noteId);
  }

  @Patch('consultation-notes/:noteId/sections/:section')
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-170: Update one legal note section (PHI encrypted at rest)' })
  updateSection(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Param('section') section: string,
    @Body() body: UpdateNoteSectionDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    if (!isLegalNoteSection(section)) {
      throw new BadRequestException(`Unsupported section "${section}".`);
    }
    return this.notes.updateSection(this.tenantId(req), noteId, section, user, body);
  }

  @Get('consultation-notes/:noteId/completeness')
  @ApiOperation({ summary: 'WP-170: Deterministic completeness from persisted sections' })
  completeness(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Req() req: Request,
  ) {
    return this.notes.getCompleteness(this.tenantId(req), noteId);
  }

  @Get('consultation-notes/:noteId/signature-readiness')
  @ApiOperation({ summary: 'WP-171: Deterministic signature readiness from persisted state' })
  signatureReadiness(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.signing.getSignatureReadiness(this.tenantId(req), noteId, user);
  }

  @Post('consultation-notes/:noteId/sign')
  @HttpCode(200)
  @RequirePermission('clinical:sign')
  @ApiOperation({ summary: 'WP-171: Sign legal consultation note and create Case' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  async sign(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    const tenantId = this.tenantId(req);
    const signed = await this.signing.signConsultationNote(tenantId, noteId, user);
    const actorId = (user.id ?? '').trim();
    const rcmHandoff = await this.rcmHandoff.dispatchAfterSign({
      tenantId,
      caseId: signed.caseId,
      consultationNoteId: signed.noteId,
      actorId,
    });
    return { ...signed, rcmHandoff };
  }
}
