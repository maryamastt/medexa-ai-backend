import {
  createDatabasePoolConfig,
  isDatabaseConfigured,
  type DatabaseSettings,
} from './database-pool-config';

describe('database pool configuration', () => {
  it('preserves the local static-password connection URL', () => {
    const settings: DatabaseSettings = {
      authMode: 'password',
      url: 'postgresql://medexa:medexa@localhost:5432/medexa',
      region: 'us-east-1',
    };

    expect(isDatabaseConfigured(settings)).toBe(true);
    expect(createDatabasePoolConfig(settings)).toMatchObject({
      connectionString: settings.url,
      connectionTimeoutMillis: 5000,
      max: 10,
    });
  });

  it('uses a fresh IAM token callback and verified TLS', async () => {
    const getAuthToken = jest.fn().mockResolvedValue('temporary-token');
    const signerFactory = jest.fn().mockReturnValue({ getAuthToken });
    const settings: DatabaseSettings = {
      authMode: 'iam',
      host: 'database.example.us-east-1.rds.amazonaws.com',
      port: 5432,
      name: 'postgres',
      user: 'postgres',
      region: 'us-east-1',
    };

    const poolConfig = createDatabasePoolConfig(settings, signerFactory);
    const password = poolConfig.password;

    expect(signerFactory).toHaveBeenCalledWith({
      hostname: settings.host,
      port: 5432,
      username: 'postgres',
      region: 'us-east-1',
    });
    expect(typeof password).toBe('function');
    await expect(
      (password as () => Promise<string>)(),
    ).resolves.toBe('temporary-token');
    expect(poolConfig.ssl).toEqual({ rejectUnauthorized: true });
  });

  it('rejects incomplete IAM settings', () => {
    const settings: DatabaseSettings = {
      authMode: 'iam',
      host: 'database.example.us-east-1.rds.amazonaws.com',
      region: 'us-east-1',
    };

    expect(isDatabaseConfigured(settings)).toBe(false);
    expect(() => createDatabasePoolConfig(settings)).toThrow(
      'Incomplete IAM database configuration',
    );
  });
});
