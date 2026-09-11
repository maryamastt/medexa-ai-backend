import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
import { RaiseDocumentationQueryDto } from './dto/raise-documentation-query.dto';
import { RespondDocumentationQueryDto } from './dto/respond-documentation-query.dto';
import { DocumentationQueryService } from './services/documentation-query.service';

@ApiTags('clinical-documentation')
@Controller()
export class DocumentationQueryController {
  constructor(
    private readonly queries: DocumentationQueryService,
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

  @Post('consultation-notes/:noteId/documentation-queries')
  @HttpCode(201)
  /**
   * Reviewer-only raise/close uses `preauth:approve` — the canonical reviewer
   * scope in `common/auth/scopes.ts` (`ROLE_SCOPES.reviewer` includes
   * `Scope.PREAUTH_APPROVE` for human-in-the-loop approval / WP-69).
   */
  @RequirePermission('preauth:approve')
  @ApiOperation({ summary: 'WP-175: Raise documentation query on signed legal note' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  raise(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body() body: RaiseDocumentationQueryDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.queries.raiseQuery(this.tenantId(req), noteId, user, body);
  }

  @Get('consultation-notes/:noteId/documentation-queries')
  @ApiOperation({ summary: 'WP-175: List documentation queries for a signed note' })
  listForNote(@Param('noteId', ParseUUIDPipe) noteId: string, @Req() req: Request) {
    return this.queries.listForNote(this.tenantId(req), noteId);
  }

  @Get('documentation-queries/:queryId')
  @ApiOperation({ summary: 'WP-175: Get documentation query detail' })
  getOne(@Param('queryId', ParseUUIDPipe) queryId: string, @Req() req: Request) {
    return this.queries.getQuery(this.tenantId(req), queryId);
  }

  @Post('documentation-queries/:queryId/respond')
  @HttpCode(200)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-175: Clinician responds with addendum consultation note' })
  respond(
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @Body() body: RespondDocumentationQueryDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.queries.respondToQuery(this.tenantId(req), queryId, user, body);
  }

  @Post('documentation-queries/:queryId/close')
  @HttpCode(200)
  @RequirePermission('preauth:approve')
  @ApiOperation({ summary: 'WP-175: Reviewer closes answered documentation query' })
  close(
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.queries.closeQuery(this.tenantId(req), queryId, user);
  }
}
