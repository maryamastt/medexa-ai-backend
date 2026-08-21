import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DenialsService } from './denials.service';

@ApiTags('denials')
@Controller('denials')
export class DenialsController {
  constructor(private readonly service: DenialsService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
