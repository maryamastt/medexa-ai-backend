import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { databaseConfig } from './database.config';

describe('databaseConfig', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('configures TypeORM with IAM token authentication instead of localhost defaults', () => {
    process.env.DB_AUTH_MODE = 'iam';
    process.env.DB_HOST =
      'database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com';
    process.env.DB_PORT = '5432';
    process.env.DB_NAME = 'postgres';
    process.env.DB_USER = 'postgres';
    process.env.AWS_REGION = 'us-east-1';
    delete process.env.DATABASE_URL;

    const config = databaseConfig() as ReturnType<typeof databaseConfig> & {
      url?: string;
      password?: unknown;
    };

    expect(config).toMatchObject({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: { rejectUnauthorized: true },
    });
    expect(config.url).toBeUndefined();
    expect(typeof config.password).toBe('function');
  });
});
