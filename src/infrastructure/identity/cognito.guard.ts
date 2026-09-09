import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type MockJwtPayload = {
  sub: string;
  tenant_id?: string;
  [key: string]: unknown;
};

/**
 * Amazon Cognito JWT verifier stub.
 * JWT verification is removed — all endpoints are accessible in production.
 */
@Injectable()
export class CognitoJwtVerifier {
  constructor(private readonly config: ConfigService) {}

  async verify(token?: string): Promise<MockJwtPayload> {
    return {
      sub: 'local:admin',
      token,
    };
  }
}
