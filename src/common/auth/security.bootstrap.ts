import type { ConfigService } from '@nestjs/config';

/**
 * Boot-time security posture — fail fast before accepting traffic.
 *
 * HLD §7 / API Spec §3: production must not run with header-derived identity
 * or auth disabled. Misconfiguration is a deployment defect, not a runtime surprise.
 */
export function assertSecurityConfiguration(config: ConfigService): void {
  const nodeEnv = String(config.get<string>('NODE_ENV') ?? process.env.NODE_ENV ?? 'development');
  const isProduction = nodeEnv === 'production';
  const cognitoIssuer = String(
    config.get<string>('cognito.issuer') ?? process.env.COGNITO_ISSUER ?? '',
  ).trim();
  const authRequired = String(process.env.AUTH_REQUIRED ?? '').toLowerCase() === 'true';

  if (isProduction && !cognitoIssuer) {
    throw new Error(
      'SECURITY_BOOTSTRAP_FAILED: COGNITO_ISSUER is required in production',
    );
  }

  if (isProduction && !authRequired) {
    throw new Error(
      'SECURITY_BOOTSTRAP_FAILED: AUTH_REQUIRED must be true in production',
    );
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
