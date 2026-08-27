import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { syncBedrockModelIds } from './bedrock-secret-sync';
import {
  BACKEND_ENV_SECRET_DEFAULTS,
  BACKEND_ENV_SECRET_NAME,
  createInitialBackendEnvSecret,
} from './backend-env-secret-contract';

describe('bedrock secret sync', () => {
  it('updates only the two Bedrock model IDs', async () => {
    const original = createInitialBackendEnvSecret();
    original.BEDROCK_SONNET_MODEL_ID = 'old-sonnet';
    original.BEDROCK_HAIKU_MODEL_ID = 'old-haiku';
    const commands: unknown[] = [];
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        if (command instanceof GetSecretValueCommand) {
          return { SecretString: JSON.stringify(original) };
        }
        if (command instanceof PutSecretValueCommand) {
          return {};
        }
        throw new Error('Unexpected command');
      },
    } as unknown as SecretsManagerClient;

    const result = await syncBedrockModelIds(client);

    expect(result).toBe('updated');
    expect(commands).toHaveLength(2);
    expect(commands[0]).toBeInstanceOf(GetSecretValueCommand);
    expect(commands[1]).toBeInstanceOf(PutSecretValueCommand);
    const putInput = (commands[1] as PutSecretValueCommand).input;
    expect(putInput.SecretId).toBe(BACKEND_ENV_SECRET_NAME);
    const updated = JSON.parse(putInput.SecretString ?? '');
    expect(updated.BEDROCK_SONNET_MODEL_ID).toBe(
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_SONNET_MODEL_ID,
    );
    expect(updated.BEDROCK_HAIKU_MODEL_ID).toBe(
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_HAIKU_MODEL_ID,
    );
    expect({
      ...updated,
      BEDROCK_SONNET_MODEL_ID: 'old-sonnet',
      BEDROCK_HAIKU_MODEL_ID: 'old-haiku',
    }).toEqual(original);
  });

  it('preserves unrelated and generated values exactly', async () => {
    const original = createInitialBackendEnvSecret();
    original.BEDROCK_SONNET_MODEL_ID = 'legacy-sonnet-profile';
    original.BEDROCK_HAIKU_MODEL_ID = 'legacy-haiku-profile';
    original.NODE_ENV = 'staging';
    original.DB_HOST = 'custom-db.example.com';
    const generatedPassword = original.OPS_ADMIN_PASSWORD;
    const generatedEncryptionKey = original.PHI_ENCRYPTION_KEY;
    const generatedHmacKey = original.PHI_HMAC_KEY;
    let putSecretString: string | undefined;
    const client = {
      send: async (command: unknown) => {
        if (command instanceof GetSecretValueCommand) {
          return { SecretString: JSON.stringify(original) };
        }
        if (command instanceof PutSecretValueCommand) {
          putSecretString = command.input.SecretString;
          return {};
        }
        throw new Error('Unexpected command');
      },
    } as unknown as SecretsManagerClient;

    await syncBedrockModelIds(client);

    const updated = JSON.parse(putSecretString ?? '');
    expect(updated.NODE_ENV).toBe('staging');
    expect(updated.DB_HOST).toBe('custom-db.example.com');
    expect(updated.OPS_ADMIN_PASSWORD).toBe(generatedPassword);
    expect(updated.PHI_ENCRYPTION_KEY).toBe(generatedEncryptionKey);
    expect(updated.PHI_HMAC_KEY).toBe(generatedHmacKey);
  });

  it('does not write when model IDs already match', async () => {
    const secret = createInitialBackendEnvSecret();
    const commands: unknown[] = [];
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        return { SecretString: JSON.stringify(secret) };
      },
    } as unknown as SecretsManagerClient;

    const result = await syncBedrockModelIds(client);

    expect(result).toBe('unchanged');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toBeInstanceOf(GetSecretValueCommand);
  });

  it('fails when SecretString is missing', async () => {
    const client = {
      send: async () => ({}),
    } as unknown as SecretsManagerClient;

    await expect(syncBedrockModelIds(client)).rejects.toThrow(
      'Backend environment secret must use a JSON SecretString value',
    );
  });

  it('fails when SecretString is not valid JSON without exposing content', async () => {
    const exposedValue = 'do-not-leak-this-secret-value';
    const client = {
      send: async () => ({ SecretString: exposedValue }),
    } as unknown as SecretsManagerClient;

    let message = '';
    try {
      await syncBedrockModelIds(client);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('not valid JSON');
    expect(message).not.toContain(exposedValue);
  });
});
