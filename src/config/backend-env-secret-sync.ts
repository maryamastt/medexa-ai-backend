import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import {
  BACKEND_ENV_SECRET_KEYS,
  BACKEND_ENV_SECRET_NAME,
  createInitialBackendEnvSecret,
} from './backend-env-secret-contract';

export type SyncMissingKeysResult = 'updated' | 'unchanged';

export async function syncMissingBackendEnvKeys(
  client: SecretsManagerClient,
): Promise<{ result: SyncMissingKeysResult; addedKeys: string[] }> {
  const response = await client.send(
    new GetSecretValueCommand({ SecretId: BACKEND_ENV_SECRET_NAME }),
  );
  if (response.SecretString === undefined) {
    throw new Error(
      'Backend environment secret must use a JSON SecretString value',
    );
  }

  const current = parseSecretObject(response.SecretString);
  const missingKeys = BACKEND_ENV_SECRET_KEYS.filter(
    (key) => !Object.prototype.hasOwnProperty.call(current, key),
  );
  if (missingKeys.length === 0) {
    return { result: 'unchanged', addedKeys: [] };
  }

  const template = createInitialBackendEnvSecret();
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(current)) {
    if (typeof value === 'string') {
      next[key] = value;
    }
  }
  for (const key of missingKeys) {
    next[key] = template[key];
    if (typeof next[key] !== 'string') {
      throw new Error(`Failed to add backend env secret key ${key}`);
    }
  }

  await client.send(
    new PutSecretValueCommand({
      SecretId: BACKEND_ENV_SECRET_NAME,
      SecretString: JSON.stringify(next),
    }),
  );
  return { result: 'updated', addedKeys: missingKeys };
}

function parseSecretObject(secretString: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(secretString);
  } catch {
    throw new Error('Backend environment secret is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Backend environment secret must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}
