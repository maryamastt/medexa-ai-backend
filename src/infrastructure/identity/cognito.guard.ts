import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

type AuthedRequest = Request & { user?: JWTPayload & Record<string, unknown> };

/**
 * Amazon Cognito JWT guard (OIDC / OAuth2).
 * When COGNITO_ISSUER is set: verify signature against Cognito JWKS.
 * When unset: Bearer-or-dev behavior (local skeleton).
 */
@Injectable()
export class CognitoAuthGuard implements CanActivate {
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(private readonly config: ConfigService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const auth = request.headers.authorization;
    const isDev = this.config.get<string>('nodeEnv') === 'development';
    const issuer = this.config.get<string>('cognito.issuer');

    if (!issuer) {
      if (isDev && !auth) return true;
      if (!auth?.startsWith('Bearer ')) {
        throw new UnauthorizedException('Missing Bearer token');
      }
      return true;
    }

    if (!auth?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bearer token');
    }
    const token = auth.slice('Bearer '.length).trim();
    if (!token) throw new UnauthorizedException('Missing Bearer token');

    try {
      if (!this.jwks) {
        this.jwks = createRemoteJWKSet(
          new URL(`${issuer.replace(/\/$/, '')}/.well-known/jwks.json`),
        );
      }
      const audience = this.config.get<string>('cognito.clientId');
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer,
        audience: audience || undefined,
      });
      request.user = payload as AuthedRequest['user'];
      return true;
    } catch {
      throw new UnauthorizedException('Invalid Cognito token');
    }
  }
}
