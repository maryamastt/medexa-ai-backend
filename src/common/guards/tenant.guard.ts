import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';


@Injectable()
export class TenantGuard implements CanActivate {


  canActivate(
    context: ExecutionContext,
  ): boolean {

    const request =
      context.switchToHttp()
        .getRequest();


    const user =
      request.user;


    if(!user){
      throw new ForbiddenException(
        'User context missing',
      );
    }


    if(!user.tenant){
      throw new ForbiddenException(
        'Tenant context missing',
      );
    }


    request.tenant =
      user.tenant;


    return true;

  }

}
