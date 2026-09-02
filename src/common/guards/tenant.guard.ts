import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';

import { isPublicApiPath } from '../tenancy/tenant-context';


@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}


  canActivate(
    context: ExecutionContext,
  ): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      PUBLIC_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) {
      return true;
    }

    const request =
      context.switchToHttp()
        .getRequest();

    if (isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const user =
      request.user;


    if (!user) {
      throw new ForbiddenException(
        'User context missing',
      );
    }


    if (!user.tenant) {
      throw new ForbiddenException(
        'Tenant context missing',
      );
    }


    request.tenant =
      user.tenant;


    return true;

  }

}
