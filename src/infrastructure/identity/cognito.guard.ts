import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';

/**
 * Amazon Cognito JWT guard stub (OIDC / OAuth2).
 * Wire JWT verification against Cognito JWKS before production.
 */
@Injectable()
export class CognitoAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const auth = request.headers.authorization;
    const isDev = this.config.get<string>('nodeEnv') === 'development';

    if (isDev && !auth) {
      // Local skeleton: allow unauthenticated for health / early wiring.
      return true;
    }

    if (!auth?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bearer token');
    }

    // TODO: verify Cognito JWT (issuer, audience, signature).
    return true;
  }
}
