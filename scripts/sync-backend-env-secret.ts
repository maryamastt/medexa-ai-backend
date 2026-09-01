import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { syncMissingBackendEnvKeys } from '../src/config/backend-env-secret-sync';
import { BACKEND_ENV_SECRET_NAME } from '../src/config/backend-env-secret-contract';

async function main(): Promise<void> {
  const { result, addedKeys } = await syncMissingBackendEnvKeys(
    new SecretsManagerClient({
      region: process.env.AWS_REGION ?? 'us-east-1',
    }),
  );
  if (result === 'unchanged') {
    console.log(`Validated ${BACKEND_ENV_SECRET_NAME} (all contract keys present)`);
    return;
  }
  console.log(
    `Updated ${BACKEND_ENV_SECRET_NAME}; added keys: ${addedKeys.join(', ')}`,
  );
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Secret sync failed: ${message}`);
    process.exitCode = 1;
  });
}
