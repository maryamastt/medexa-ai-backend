import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { JWTPayload } from 'jose';

type JoseModule = typeof import('jose');

/** Keep jose's ESM entry point lazy under the CommonJS Nest/Jest build. */
const loadJose = (): Promise<JoseModule> =>
  Function('return import("jose")')() as Promise<JoseModule>;

/**
 * Focused Amazon Cognito JWT verifier (OIDC / OAuth2).
 * Authentication policy and account loading belong to the application AuthGuard.
 */
@Injectable()
export class CognitoJwtVerifier {
  private jwks: ReturnType<JoseModule['createRemoteJWKSet']> | null = null;
  private jwksIssuer: string | null = null;

  constructor(private readonly config: ConfigService) {}

  async verify(token: string): Promise<JWTPayload> {
    const issuer = this.config.get<string>('cognito.issuer');
    const audience = this.config.get<string>('cognito.clientId');
    if (!issuer || !audience) {
      throw new UnauthorizedException(
        'Cognito authentication is not configured',
      );
    }

    try {
      const { createRemoteJWKSet, jwtVerify } = await loadJose();
      if (!this.jwks || this.jwksIssuer !== issuer) {
        this.jwks = createRemoteJWKSet(
          new URL(`${issuer.replace(/\/$/, '')}/.well-known/jwks.json`),
        );
        this.jwksIssuer = issuer;
      }
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer,
        audience,
      });
      return payload;
    } catch {
      throw new UnauthorizedException('Invalid Cognito token');
    }
  }
}
