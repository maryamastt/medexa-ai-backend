import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { bootstrapBackendEnvSecret } from '../src/config/backend-env-secret-bootstrap';
import { BACKEND_ENV_SECRET_NAME } from '../src/config/backend-env-secret-contract';

async function main(): Promise<void> {
  const result = await bootstrapBackendEnvSecret(new SecretsManagerClient({}));
  console.log(
    result === 'created'
      ? `Created ${BACKEND_ENV_SECRET_NAME}`
      : `Validated existing ${BACKEND_ENV_SECRET_NAME}`,
  );
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Secret bootstrap failed: ${message}`);
    process.exitCode = 1;
  });
}
