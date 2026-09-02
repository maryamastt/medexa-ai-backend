import {
  CreateSecretCommand,
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import {
  BACKEND_ENV_SECRET_NAME,
  createInitialBackendEnvSecret,
  validateBackendEnvSecretString,
} from './backend-env-secret-contract';

export type BootstrapResult = 'created' | 'validated';

export async function bootstrapBackendEnvSecret(
  client: SecretsManagerClient,
): Promise<BootstrapResult> {
  try {
    await validateExistingSecret(client);
    return 'validated';
  } catch (error) {
    if (!isAwsError(error, 'ResourceNotFoundException')) {
      throw error;
    }
  }

  const secretString = JSON.stringify(createInitialBackendEnvSecret());
  try {
    await client.send(
      new CreateSecretCommand({
        Name: BACKEND_ENV_SECRET_NAME,
        Description:
          'Medexa development backend ECS application environment contract',
        SecretString: secretString,
      }),
    );
    return 'created';
  } catch (error) {
    if (!isAwsError(error, 'ResourceExistsException')) {
      throw error;
    }

    await validateExistingSecret(client);
    return 'validated';
  }
}

async function validateExistingSecret(
  client: SecretsManagerClient,
): Promise<void> {
  const response = await client.send(
    new GetSecretValueCommand({ SecretId: BACKEND_ENV_SECRET_NAME }),
  );
  if (response.SecretString === undefined) {
    throw new Error(
      'Backend environment secret must use a JSON SecretString value',
    );
  }
  validateBackendEnvSecretString(response.SecretString);
}

function isAwsError(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}
