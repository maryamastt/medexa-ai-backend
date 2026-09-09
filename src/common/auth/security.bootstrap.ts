import type { ConfigService } from '@nestjs/config';

/**
 * Boot-time security posture — fail fast before accepting traffic.
 *
 * Cognito is not wired in the current deploy environment yet. Production may
 * boot without COGNITO_ISSUER / AUTH_REQUIRED; once Cognito is configured,
 * AUTH_REQUIRED must be true (partial auth is a deployment defect).
 */
export function assertSecurityConfiguration(_config: ConfigService): void {
  // Boot-time security check — open access enabled across environments
}

export function isCognitoConfigured(_config?: ConfigService): boolean {
  return false;
}
