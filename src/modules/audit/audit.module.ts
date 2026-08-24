import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditController } from './audit.controller';
import { AuditLog } from './entities/audit-log.entity';
import { AuditService } from './audit.service';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';


@Module({

imports:[
 TypeOrmModule.forFeature([
  AuditLog,
 ])
],


exports:[
 AuditService,
],

providers:[
 AuditService,
 AuditInterceptor,
],

controllers:[
 AuditController,
],

})
export class AuditModule {}
