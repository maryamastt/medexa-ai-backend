import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { syncBedrockModelIds } from '../src/config/bedrock-secret-sync';

async function main(): Promise<void> {
  const result = await syncBedrockModelIds(
    new SecretsManagerClient({
      region: process.env.AWS_REGION ?? 'us-east-1',
    }),
  );
  console.log(result);
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
