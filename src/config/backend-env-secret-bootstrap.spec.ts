import {
  CreateSecretCommand,
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
import {
  bootstrapBackendEnvSecret,
  type BootstrapResult,
} from './backend-env-secret-bootstrap';
import {
  BACKEND_ENV_SECRET_NAME,
  createInitialBackendEnvSecret,
  validateBackendEnvSecretString,
} from './backend-env-secret-contract';

describe('backend environment secret bootstrap', () => {
  it('validates an existing secret without modifying it', async () => {
    const commands: unknown[] = [];
    const existingSecret = JSON.stringify(createInitialBackendEnvSecret());
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        return { SecretString: existingSecret };
      },
    } as unknown as SecretsManagerClient;

    const result: BootstrapResult = await bootstrapBackendEnvSecret(client);

    expect(result).toBe('validated');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toBeInstanceOf(GetSecretValueCommand);
  });

  it('creates a valid generated secret only when it is absent', async () => {
    const commands: unknown[] = [];
    let createdSecretString: string | undefined;
    const client = {
      send: async (command: unknown) => {
        commands.push(command);
        if (command instanceof GetSecretValueCommand) {
          const error = new Error('not found');
          error.name = 'ResourceNotFoundException';
          throw error;
        }
        if (command instanceof CreateSecretCommand) {
          createdSecretString = command.input.SecretString;
          return {};
        }
        throw new Error('Unexpected command');
      },
    } as unknown as SecretsManagerClient;

    const result = await bootstrapBackendEnvSecret(client);

    expect(result).toBe('created');
    expect(commands).toHaveLength(2);
    expect((commands[1] as CreateSecretCommand).input.Name).toBe(
      BACKEND_ENV_SECRET_NAME,
    );
    expect(() =>
      validateBackendEnvSecretString(createdSecretString ?? ''),
    ).not.toThrow();
  });
});
