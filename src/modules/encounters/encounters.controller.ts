import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { EncountersService } from './encounters.service';

@ApiTags('encounters')
@Controller('encounters')
export class EncountersController {
  constructor(private readonly service: EncountersService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
