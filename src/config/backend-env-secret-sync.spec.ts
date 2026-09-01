import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import { syncMissingBackendEnvKeys } from './backend-env-secret-sync';
import {
  BACKEND_ENV_SECRET_DEFAULTS,
  BACKEND_ENV_SECRET_NAME,
  createInitialBackendEnvSecret,
} from './backend-env-secret-contract';

describe('backend env secret sync', () => {
  it('adds missing contract keys with defaults and generated credentials', async () => {
    const original = createInitialBackendEnvSecret();
    delete original.SQS_REMITTANCE_QUEUE_URL;
    delete original.SQS_REMITTANCE_DLQ_URL;
    delete original.RECON_ENABLE_QUEUE_CONSUMER;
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

    const { result, addedKeys } = await syncMissingBackendEnvKeys(client);

    expect(result).toBe('updated');
    expect(addedKeys).toEqual([
      'SQS_REMITTANCE_QUEUE_URL',
      'SQS_REMITTANCE_DLQ_URL',
      'RECON_ENABLE_QUEUE_CONSUMER',
    ]);
    const updated = JSON.parse(putSecretString ?? '');
    expect(updated.SQS_REMITTANCE_QUEUE_URL).toBe(
      BACKEND_ENV_SECRET_DEFAULTS.SQS_REMITTANCE_QUEUE_URL,
    );
    expect(updated.RECON_ENABLE_QUEUE_CONSUMER).toBe('false');
    expect(updated.OPS_ADMIN_PASSWORD).toBe(original.OPS_ADMIN_PASSWORD);
  });

  it('preserves existing values exactly', async () => {
    const original = createInitialBackendEnvSecret();
    original.NODE_ENV = 'staging';
    original.DB_HOST = 'custom-db.example.com';
    original.SQS_REMITTANCE_QUEUE_URL = 'https://sqs.example.com/queue';
    const generatedPassword = original.OPS_ADMIN_PASSWORD;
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

    delete original.SQS_APPEAL_GEN_QUEUE_URL;
    await syncMissingBackendEnvKeys(client);

    const updated = JSON.parse(putSecretString ?? '');
    expect(updated.NODE_ENV).toBe('staging');
    expect(updated.DB_HOST).toBe('custom-db.example.com');
    expect(updated.SQS_REMITTANCE_QUEUE_URL).toBe(
      'https://sqs.example.com/queue',
    );
    expect(updated.OPS_ADMIN_PASSWORD).toBe(generatedPassword);
  });

  it('does not write when all contract keys are present', async () => {
    const secret = createInitialBackendEnvSecret();
    const commands: unknown[] = [];
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        return { SecretString: JSON.stringify(secret) };
      },
    } as unknown as SecretsManagerClient;

    const { result, addedKeys } = await syncMissingBackendEnvKeys(client);

    expect(result).toBe('unchanged');
    expect(addedKeys).toEqual([]);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toBeInstanceOf(GetSecretValueCommand);
  });

  it('fails when SecretString is missing', async () => {
    const client = {
      send: async () => ({}),
    } as unknown as SecretsManagerClient;

    await expect(syncMissingBackendEnvKeys(client)).rejects.toThrow(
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
      await syncMissingBackendEnvKeys(client);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('not valid JSON');
    expect(message).not.toContain(exposedValue);
  });

  it('writes to the configured secret id', async () => {
    const original = createInitialBackendEnvSecret();
    delete original.SQS_REMITTANCE_QUEUE_URL;
    const commands: unknown[] = [];
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        if (command instanceof GetSecretValueCommand) {
          return { SecretString: JSON.stringify(original) };
        }
        return {};
      },
    } as unknown as SecretsManagerClient;

    await syncMissingBackendEnvKeys(client);

    const putInput = (commands[1] as PutSecretValueCommand).input;
    expect(putInput.SecretId).toBe(BACKEND_ENV_SECRET_NAME);
  });
});
