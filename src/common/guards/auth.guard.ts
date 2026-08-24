import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { AccountsService } from '../../modules/accounts/accounts.service';


@Injectable()
export class AuthGuard implements CanActivate {


  constructor(
    private readonly accountsService: AccountsService,
  ){}


  async canActivate(
    context: ExecutionContext,
  ): Promise<boolean> {


    const request =
      context.switchToHttp()
      .getRequest();


    /*
      Temporary Cognito simulation.
      Later replace with JWT verification.
    */

    const cognitoSub =
      request.headers['x-user-sub'];


    if(!cognitoSub){
      throw new UnauthorizedException(
        'Missing user identity',
      );
    }


    const user =
      await this.accountsService.findByCognitoSub(
        cognitoSub,
      );


    if(!user){
      throw new UnauthorizedException(
        'User not found',
      );
    }


    request.user = user;


    return true;

  }

}
