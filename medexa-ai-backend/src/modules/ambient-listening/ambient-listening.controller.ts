import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AmbientListeningService } from './ambient-listening.service';

@ApiTags('ambient-listening')
@Controller('ambient-listening')
export class AmbientListeningController {
  constructor(private readonly service: AmbientListeningService) {}

  @Get('status')
  @ApiOperation({ summary: 'Ambient listening / Group C module status' })
  status() {
    return this.service.status();
  }
}
