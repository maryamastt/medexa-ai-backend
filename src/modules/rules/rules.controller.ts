import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Scope } from '../../common/auth/scopes';
import { RequireScopes } from '../../common/decorators/authz.decorator';
import {
  CreateRuleDto,
  EvaluateRulesDto,
  PromoteLearnedRuleDto,
  PublishVersionDto,
  RetireRuleDto,
} from './dto/rules.dto';
import { RulesService } from './rules.service';

/**
 * Group K HTTP surface — API Spec §5.10 + BRVR browse + WP-106 promote/activate.
 * Static paths are declared before `:ruleId` so Nest does not treat "evaluate" as a UUID.
 *
 * Authorization: the register is read widely and written narrowly. `rules:read`
 * is the class default; every mutation names `rules:write`. Activation — the
 * Under review → Active transition that lets an L3 learned rule start
 * participating in determinations — additionally requires `preauth:approve`,
 * because it is the human checkpoint the SOW puts on the learning loop, not an
 * ordinary edit.
 */
@ApiTags('rules')
@ApiBearerAuth()
@Controller('rules')
@RequireScopes(Scope.RULES_READ)
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get('status')
  @ApiOperation({ summary: 'Group K module readiness' })
  status() {
    return this.rules.status();
  }

  @Get()
  @ApiOperation({ summary: 'List rules (API Spec §5.10)' })
  list(
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('workflowStep') workflowStep?: string,
    @Query('payer') payer?: string,
    @Query('q') q?: string,
  ) {
    return this.rules.list({ status, source, workflowStep, payer, q });
  }

  @Get('conflicts')
  @ApiOperation({ summary: 'Detect overlapping Active rules' })
  conflicts(@Query('workflowStep') workflowStep?: string) {
    return this.rules.listConflicts(workflowStep);
  }

  @Get('brvr')
  @ApiOperation({ summary: 'Browse BRVR registry (read-only)' })
  brvr() {
    return this.rules.listBrvr();
  }

  @Post('evaluate')
  @ApiOperation({ summary: 'Evaluate Active rules against a case context' })
  evaluate(@Body() dto: EvaluateRulesDto) {
    return this.rules.evaluate(dto);
  }

  @Post('learned/promote')
  @RequireScopes(Scope.RULES_WRITE)
  @ApiOperation({ summary: 'WP-106 — mint Learned rule in Under review' })
  @ApiHeader({ name: 'x-actor', required: false })
  promoteLearned(
    @Body() dto: PromoteLearnedRuleDto,
    @Headers('x-actor') actor?: string,
  ) {
    return this.rules.promoteLearned(dto, actor ?? 'system');
  }

  @Post()
  @RequireScopes(Scope.RULES_WRITE)
  @ApiOperation({ summary: 'Create Medexa Active rule + v1' })
  @ApiHeader({ name: 'x-actor', required: false })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  create(
    @Body() dto: CreateRuleDto,
    @Headers('x-actor') actor?: string,
    @Headers('x-tenant-id') tenantId?: string,
  ) {
    return this.rules.create(dto, actor ?? 'system', tenantId);
  }

  @Get(':ruleId')
  @ApiOperation({ summary: 'Get one rule with versions' })
  get(@Param('ruleId', ParseUUIDPipe) ruleId: string) {
    return this.rules.get(ruleId);
  }

  @Get(':ruleId/versions')
  @ApiOperation({ summary: 'List append-only rule versions' })
  versions(@Param('ruleId', ParseUUIDPipe) ruleId: string) {
    return this.rules.versions(ruleId);
  }

  @Post(':ruleId/versions')
  @RequireScopes(Scope.RULES_WRITE)
  @ApiOperation({ summary: 'Publish a new version (append-only)' })
  @ApiHeader({ name: 'x-actor', required: false })
  publishVersion(
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() dto: PublishVersionDto,
    @Headers('x-actor') actor?: string,
  ) {
    return this.rules.publishVersion(ruleId, dto, actor ?? 'system');
  }

  @Post(':ruleId/retire')
  @RequireScopes(Scope.RULES_WRITE)
  @ApiOperation({ summary: 'Retire a rule (set effectiveTo + Retired)' })
  @ApiHeader({ name: 'x-actor', required: false })
  retire(
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() dto: RetireRuleDto,
    @Headers('x-actor') actor?: string,
  ) {
    return this.rules.retire(ruleId, dto, actor ?? 'system');
  }

  @Post(':ruleId/activate')
  @RequireScopes(Scope.RULES_WRITE, Scope.PREAUTH_APPROVE)
  @ApiOperation({ summary: 'Human checkpoint: Under review → Active' })
  @ApiHeader({ name: 'x-actor', required: false })
  activate(
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Headers('x-actor') actor?: string,
  ) {
    return this.rules.activateLearned(ruleId, actor ?? 'system');
  }
}
