import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { CognitoJwtVerifier } from '../../infrastructure/identity/cognito.guard';
import { AccountsService } from '../../modules/accounts/accounts.service';
import {
  PUBLIC_ROUTE_KEY,
} from '../decorators/public.decorator';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly verifier: CognitoJwtVerifier,
  ) {}

  async canActivate(
    context: ExecutionContext,
  ): Promise<boolean> {
    const isPublic =
      this.reflector.getAllAndOverride<boolean>(
        PUBLIC_ROUTE_KEY,
        [
          context.getHandler(),
          context.getClass(),
        ],
      );
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: unknown;
    }>();
    const issuer = this.config.get<string>('cognito.issuer');
    let cognitoSub: string;
    let tokenTenantId: string | undefined;

    if (issuer) {
      const authorization = request.headers.authorization;
      if (
        typeof authorization !== 'string' ||
        !authorization.startsWith('Bearer ')
      ) {
        throw new UnauthorizedException('Missing Bearer token');
      }
      const token = authorization.slice('Bearer '.length).trim();
      if (!token) {
        throw new UnauthorizedException('Missing Bearer token');
      }

      const claims = await this.verifier.verify(token);
      if (typeof claims.sub !== 'string' || !claims.sub) {
        throw new UnauthorizedException('Cognito token is missing subject');
      }
      cognitoSub = claims.sub;
      tokenTenantId =
        typeof claims.tenant_id === 'string'
          ? claims.tenant_id
          : undefined;
    } else {
      const isDevelopment =
        this.config.get<string>('nodeEnv') === 'development';
      if (!isDevelopment) {
        throw new UnauthorizedException(
          'Cognito authentication is not configured',
        );
      }
      const simulatedSub = request.headers['x-user-sub'];
      if (typeof simulatedSub !== 'string' || !simulatedSub) {
        throw new UnauthorizedException('Missing user identity');
      }
      cognitoSub = simulatedSub;
    }

    const user =
      await this.accountsService.findByCognitoSub(cognitoSub);
    if (!user) {
      throw new UnauthorizedException(
        'User not found',
      );
    }

    if (
      issuer &&
      tokenTenantId !== user.tenant.id
    ) {
      throw new UnauthorizedException(
        'Token tenant does not match account tenant',
      );
    }
    request.user = user;
    return true;
  }
}
