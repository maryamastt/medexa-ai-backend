import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import {
  EvaluateRulesDto,
  ImportBrvrDto,
  PromoteLearnedDto,
  PublishRuleDto,
  ResolveDivergenceDto,
} from './dto/rules.dto';
import { RulesService } from './rules.service';

interface TenantContext {
  id: string;
}

interface Actor {
  id?: string;
  email?: string;
}

@ApiTags('rules')
@Controller('rules')
export class RulesController {
  constructor(private readonly service: RulesService) {}

  @Get('status')
  status() {
    return this.service.status();
  }

  @Get()
  @RequirePermission('rules:read')
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query('workflowStep') workflowStep?: string,
  ) {
    return this.service.list(tenant?.id ?? null, workflowStep);
  }

  @Get('conflicts')
  @RequirePermission('rules:read')
  conflicts(@CurrentTenant() tenant: TenantContext) {
    return this.service.conflicts(tenant?.id ?? null);
  }

  @Get('categories')
  @RequirePermission('rules:read')
  categories() {
    return this.service.categories();
  }

  @Get('brvr')
  @RequirePermission('rules:read')
  brvr() {
    return this.service.listBrvr();
  }

  @Post('brvr/import')
  @RequirePermission('rules:author')
  importBrvr(@Body() dto: ImportBrvrDto) {
    return this.service.importBrvr(dto);
  }

  @Post('evaluate')
  @RequirePermission('rules:read')
  evaluate(@Body() dto: EvaluateRulesDto, @CurrentTenant() tenant: TenantContext) {
    return this.service.evaluate(dto, tenant?.id ?? null);
  }

  @Post('publish')
  @RequirePermission('rules:author')
  publish(
    @Body() dto: PublishRuleDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: Actor,
  ) {
    return this.service.publish(dto, tenant?.id ?? null, user?.email || user?.id || 'system');
  }

  @Post()
  @RequirePermission('rules:author')
  create(
    @Body() dto: PublishRuleDto,
    @CurrentTenant() tenant: TenantContext,
    @CurrentUser() user: Actor,
  ) {
    return this.service.publish(dto, tenant?.id ?? null, user?.email || user?.id || 'system');
  }

  @Post('learned/promote')
  @RequirePermission('rules:author')
  promote(@Body() dto: PromoteLearnedDto, @CurrentUser() user: Actor) {
    return this.service.promote(dto, user?.email || user?.id || 'system');
  }

  @Post('divergences/resolve')
  @RequirePermission('rules:author')
  resolve(@Body() dto: ResolveDivergenceDto, @CurrentUser() user: Actor) {
    return this.service.resolveDivergence(dto, user?.email || user?.id || 'system');
  }

  @Get(':id/versions')
  @RequirePermission('rules:read')
  versions(@Param('id') id: string) {
    return this.service.versions(id);
  }

  @Post(':id/retire')
  @RequirePermission('rules:author')
  retire(@Param('id') id: string, @CurrentUser() user: Actor) {
    return this.service.retire(id, user?.email || user?.id || 'system');
  }

  @Post(':id/activate')
  @RequirePermission('rules:author')
  activate(@Param('id') id: string, @CurrentUser() user: Actor) {
    return this.service.activate(id, user?.email || user?.id || 'system');
  }

  @Get(':id')
  @RequirePermission('rules:read')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }
}
