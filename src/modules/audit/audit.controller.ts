import {
  Controller,
  Post,
  Body,
  Get,
} from '@nestjs/common';

import { AuditService } from './audit.service';


@Controller('audit')
export class AuditController {


  constructor(
    private readonly service: AuditService,
  ){}


  @Post()
  create(
    @Body() body:any,
  ){

    return this.service.log(body);

  }


  @Get()
  findAll(){

    return this.service.findAll();

  }


}
