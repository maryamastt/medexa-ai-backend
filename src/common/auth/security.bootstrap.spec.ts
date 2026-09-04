import type { ConfigService } from '@nestjs/config';
import {
  assertSecurityConfiguration,
  isCognitoConfigured,
} from './security.bootstrap';

function configWith(values: Record<string, string | undefined>): ConfigService {
  return {
    get: <T = string>(key: string) => values[key] as T | undefined,
  } as ConfigService;
}

describe('assertSecurityConfiguration', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevIssuer = process.env.COGNITO_ISSUER;
  const prevAuth = process.env.AUTH_REQUIRED;

  afterEach(() => {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevIssuer === undefined) delete process.env.COGNITO_ISSUER;
    else process.env.COGNITO_ISSUER = prevIssuer;
    if (prevAuth === undefined) delete process.env.AUTH_REQUIRED;
    else process.env.AUTH_REQUIRED = prevAuth;
  });

  it('allows production boot when Cognito issuer is unset (deferred)', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.COGNITO_ISSUER;
    delete process.env.AUTH_REQUIRED;

    expect(() =>
      assertSecurityConfiguration(configWith({ NODE_ENV: 'production' })),
    ).not.toThrow();
  });

  it('fails when Cognito is set but AUTH_REQUIRED is false in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.COGNITO_ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_x';
    process.env.AUTH_REQUIRED = 'false';

    expect(() =>
      assertSecurityConfiguration(
        configWith({
          NODE_ENV: 'production',
          'cognito.issuer': process.env.COGNITO_ISSUER,
        }),
      ),
    ).toThrow(/Cognito is configured but AUTH_REQUIRED is false/);
  });

  it('allows production when Cognito and AUTH_REQUIRED are both set', () => {
    process.env.NODE_ENV = 'production';
    process.env.COGNITO_ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_x';
    process.env.AUTH_REQUIRED = 'true';

    expect(() =>
      assertSecurityConfiguration(
        configWith({
          NODE_ENV: 'production',
          'cognito.issuer': process.env.COGNITO_ISSUER,
        }),
      ),
    ).not.toThrow();
  });

  it('reports Cognito configured only when issuer is non-empty', () => {
    expect(isCognitoConfigured(configWith({}))).toBe(false);
    expect(
      isCognitoConfigured(
        configWith({ 'cognito.issuer': 'https://cognito-idp.example/us-east-1_x' }),
      ),
    ).toBe(true);
  });
});
