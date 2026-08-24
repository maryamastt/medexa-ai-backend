import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';

import { Observable } from 'rxjs';

import { Reflector } from '@nestjs/core';

import {
  AUDIT_KEY,
} from '../decorators/audit.decorator';

import { AuditService } from '../../modules/audit/audit.service';


@Injectable()
export class AuditInterceptor
implements NestInterceptor {


constructor(
 private readonly reflector:Reflector,
 private readonly auditService:AuditService,
){}



async intercept(
 context:ExecutionContext,
 next:CallHandler,
):Promise<Observable<any>> {


 const action =
 this.reflector.get<string>(
   AUDIT_KEY,
   context.getHandler(),
 );


 if(action){

  const request =
   context.switchToHttp()
   .getRequest();


  const user =
   request.user;


  if(user){

   await this.auditService.log({

    userId:user.id,

    tenantId:user.tenant.id,

    action,

    resource:
      request.url,

    metadata:{
      method:request.method,
    },

   });

  }

 }


 return next.handle();

}


}
