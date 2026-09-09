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
      ...(action === 'eligibility.run' && request.body?.force === true
        ? {
            force: true,
            reason: typeof request.body?.reason === 'string'
              ? request.body.reason.trim().slice(0, 500)
              : '',
          }
        : {}),
      ...(action === 'eligibility.bypass'
        ? {
            justification: typeof request.body?.justification === 'string'
              ? request.body.justification.trim().slice(0, 500)
              : '',
            recordedAt: new Date().toISOString(),
          }
        : {}),
    },

   });

  }

 }


 return next.handle();

}


}
