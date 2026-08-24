import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AuditLog } from './entities/audit-log.entity';


@Injectable()
export class AuditService {


constructor(
  @InjectRepository(AuditLog)
  private readonly auditRepository:
  Repository<AuditLog>,
){}



async log(
 data:Partial<AuditLog>,
){

 const audit =
   this.auditRepository.create(data);


 return this.auditRepository.save(audit);

}



async findAll(){

 return this.auditRepository.find({
   order:{
     createdAt:'DESC',
   },
 });

}


}
