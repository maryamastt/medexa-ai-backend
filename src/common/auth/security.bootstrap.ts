import type { ConfigService } from '@nestjs/config';

/**
 * Boot-time security posture — fail fast before accepting traffic.
 *
 * Cognito is not wired in the current deploy environment yet. Production may
 * boot without COGNITO_ISSUER / AUTH_REQUIRED; once Cognito is configured,
 * AUTH_REQUIRED must be true (partial auth is a deployment defect).
 */
export function assertSecurityConfiguration(config: ConfigService): void {
  const nodeEnv = String(config.get<string>('NODE_ENV') ?? process.env.NODE_ENV ?? 'development');
  const isProduction = nodeEnv === 'production';
  const cognitoIssuer = String(
    config.get<string>('cognito.issuer') ?? process.env.COGNITO_ISSUER ?? '',
  ).trim();
  const authRequired = String(process.env.AUTH_REQUIRED ?? '').toLowerCase() === 'true';

  if (isProduction && !cognitoIssuer) {
    // Temporary: Cognito deferred — allow ECS boot until pool + issuer are set.
    // eslint-disable-next-line no-console
    console.warn(
      '[Medexa] SECURITY: COGNITO_ISSUER unset in production — Cognito auth deferred',
    );
    return;
  }

  if (cognitoIssuer && !authRequired && isProduction) {
    throw new Error(
      'SECURITY_BOOTSTRAP_FAILED: Cognito is configured but AUTH_REQUIRED is false',
    );
  }
}

export function isCognitoConfigured(config: ConfigService): boolean {
  return Boolean(
    String(config.get<string>('cognito.issuer') ?? process.env.COGNITO_ISSUER ?? '').trim(),
  );
}
