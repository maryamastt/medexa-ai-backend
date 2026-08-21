import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PreauthService } from './preauth.service';

@ApiTags('preauth')
@Controller('preauth')
export class PreauthController {
  constructor(private readonly service: PreauthService) {}

  @Get('status')
  status() {
    return this.service.status();
  }
}
