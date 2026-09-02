import {
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { ExportNoteQueryDto } from './dto/export-note-query.dto';
import { NotesExportService } from './notes-export.service';

@ApiTags('notes')
@Controller('notes')
export class NotesController {
  constructor(
    private readonly exportService: NotesExportService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string | undefined {
    return (
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      undefined
    );
  }

  @Get(':noteId/export')
  @RequirePermission('notes:read')
  @Audit('notes.export')
  @ApiOperation({ summary: 'Export signed consultation note (WP-177)' })
  async exportNote(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Query() query: ExportNoteQueryDto,
    @Req() req: Request,
    @Headers('x-actor') actorHeader?: string,
  ) {
    const actor =
      actorHeader ??
      (req.headers['x-user-sub'] as string | undefined) ??
      'system';
    const result = await this.exportService.export(
      noteId,
      this.tenantId(req),
      actor,
      query.format ?? 'json',
    );
    return {
      ...result.body,
      _contentType: result.contentType,
    };
  }
}
