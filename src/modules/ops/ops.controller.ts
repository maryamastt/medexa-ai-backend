import {
  Controller,
  Get,
  Header,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { OpsAuthGuard } from './ops-auth.guard';
import { OPS_DASHBOARD_HTML } from './ops-dashboard';
import { OpsLogQueryDto } from './ops-log-query.dto';
import { OpsService } from './ops.service';

@Controller('ops')
@Public()
@UseGuards(OpsAuthGuard)
export class OpsController {
  constructor(private readonly ops: OpsService) {}

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  dashboard(): string {
    return OPS_DASHBOARD_HTML;
  }

  @Get('summary')
  summary() {
    return this.ops.getSummary();
  }

  @Get('logs')
  logs(@Query() query: OpsLogQueryDto) {
    return this.ops.getLogs(query.sinceMinutes, query.limit);
  }
}
