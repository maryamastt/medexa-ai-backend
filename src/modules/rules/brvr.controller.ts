import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { ImportBrvrDto } from './dto/rules.dto';
import { RulesService } from './rules.service';

@ApiTags('brvr')
@Controller('brvr')
export class BrvrController {
  constructor(private readonly service: RulesService) {}

  @Get()
  @RequirePermission('rules:read')
  list() {
    return this.service.listBrvr();
  }

  @Post('import')
  @RequirePermission('rules:author')
  import(@Body() dto: ImportBrvrDto) {
    return this.service.importBrvr(dto);
  }
}
