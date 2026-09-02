import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import {
  BACKEND_ENV_SECRET_DEFAULTS,
  BACKEND_ENV_SECRET_NAME,
  validateBackendEnvSecretString,
} from './backend-env-secret-contract';

export async function syncBedrockModelIds(
  client: SecretsManagerClient,
): Promise<'updated' | 'unchanged'> {
  const response = await client.send(
    new GetSecretValueCommand({ SecretId: BACKEND_ENV_SECRET_NAME }),
  );
  if (response.SecretString === undefined) {
    throw new Error(
      'Backend environment secret must use a JSON SecretString value',
    );
  }
  const current = validateBackendEnvSecretString(response.SecretString);
  const next = {
    ...current,
    BEDROCK_SONNET_MODEL_ID:
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_SONNET_MODEL_ID,
    BEDROCK_HAIKU_MODEL_ID:
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_HAIKU_MODEL_ID,
  };
  if (
    next.BEDROCK_SONNET_MODEL_ID === current.BEDROCK_SONNET_MODEL_ID &&
    next.BEDROCK_HAIKU_MODEL_ID === current.BEDROCK_HAIKU_MODEL_ID
  ) {
    return 'unchanged';
  }
  await client.send(
    new PutSecretValueCommand({
      SecretId: BACKEND_ENV_SECRET_NAME,
      SecretString: JSON.stringify(next),
    }),
  );
  return 'updated';
}
