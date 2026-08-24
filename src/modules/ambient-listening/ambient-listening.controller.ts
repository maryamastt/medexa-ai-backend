import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AmbientListeningService } from './ambient-listening.service';

@ApiTags('ambient-listening')
@Controller('ambient-listening')
export class AmbientListeningController {
  constructor(private readonly service: AmbientListeningService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
