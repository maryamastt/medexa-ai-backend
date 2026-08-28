import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';

import {
  PERMISSIONS_KEY,
} from '../decorators/permissions.decorator';


@Injectable()
export class PermissionGuard
implements CanActivate {


  constructor(
    private reflector:Reflector,
  ){}


  canActivate(
    context:ExecutionContext,
  ):boolean {


    const requiredPermissions =
      this.reflector.getAllAndOverride<string[]>(
        PERMISSIONS_KEY,
        [
          context.getHandler(),
          context.getClass(),
        ],
      );


    if(!requiredPermissions){
      return true;
    }


    const request =
      context.switchToHttp()
      .getRequest();


    const user =
      request.user;


    if(!user){
      throw new ForbiddenException(
        'User missing',
      );
    }


    const userPermissions =
      user.permissions || [];

    if (userPermissions.includes('*')) {
      return true;
    }

    const hasPermission =
      requiredPermissions.every(
        permission =>
          userPermissions.includes(permission),
      );


    if(!hasPermission){
      throw new ForbiddenException(
        'Insufficient permissions',
      );
    }


    return true;

  }

}
