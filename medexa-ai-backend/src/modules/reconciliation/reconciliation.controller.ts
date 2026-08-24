import { Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReconciliationService } from './reconciliation.service';

@ApiTags('reconciliation')
@Controller('reconciliation')
export class ReconciliationController {
  constructor(private readonly service: ReconciliationService) {}

  @Get('status')
  status() {
    return this.service.status();
  }

  @Post('variances/:varianceId/route-to-appeal')
  @ApiOperation({
    summary:
      'WP-85: route variance to DenialCase + Appeal (denials handoff; full flag_variance still skeleton)',
  })
  routeToAppeal(@Param('varianceId', ParseUUIDPipe) varianceId: string) {
    return this.service.routeToAppeal(varianceId);
  }
}
