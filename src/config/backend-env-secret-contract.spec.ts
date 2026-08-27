import {
  BACKEND_ENV_SECRET_KEYS,
  createInitialBackendEnvSecret,
  validateBackendEnvSecretString,
} from './backend-env-secret-contract';

describe('backend environment secret contract', () => {
  it('creates every required key with independent generated credentials', () => {
    const secret = createInitialBackendEnvSecret();

    expect(Object.keys(secret).sort()).toEqual(
      [...BACKEND_ENV_SECRET_KEYS].sort(),
    );
    expect(secret.OPS_ADMIN_USERNAME).toBe('admin');
    expect(secret.OPS_ADMIN_PASSWORD).toHaveLength(43);
    expect(secret.PHI_ENCRYPTION_KEY).toHaveLength(44);
    expect(secret.PHI_HMAC_KEY).toHaveLength(44);
    expect(new Set([
      secret.OPS_ADMIN_PASSWORD,
      secret.PHI_ENCRYPTION_KEY,
      secret.PHI_HMAC_KEY,
    ]).size).toBe(3);
  });

  it('rejects a secret with a missing required key', () => {
    const secret = createInitialBackendEnvSecret();
    delete secret.PHI_HMAC_KEY;

    expect(() => validateBackendEnvSecretString(JSON.stringify(secret))).toThrow(
      'missing required keys: PHI_HMAC_KEY',
    );
  });

  it('never includes secret values in validation errors', () => {
    const exposedValue = 'do-not-leak-this-secret-value';
    const secret = createInitialBackendEnvSecret();
    secret.PHI_ENCRYPTION_KEY = exposedValue;

    let message = '';
    try {
      validateBackendEnvSecretString(JSON.stringify(secret));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('PHI_ENCRYPTION_KEY');
    expect(message).not.toContain(exposedValue);
  });
});
