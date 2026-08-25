import { Signer } from '@aws-sdk/rds-signer';
import type { PoolConfig } from 'pg';

export interface DatabaseSettings {
  authMode: 'password' | 'iam';
  url?: string;
  host?: string;
  port?: number;
  name?: string;
  user?: string;
  region: string;
}

interface RdsSigner {
  getAuthToken(): Promise<string>;
}

export type RdsSignerFactory = (options: {
  hostname: string;
  port: number;
  username: string;
  region: string;
}) => RdsSigner;

const defaultSignerFactory: RdsSignerFactory = (options) =>
  new Signer(options);

export function isDatabaseConfigured(settings: DatabaseSettings): boolean {
  if (settings.authMode === 'password') return Boolean(settings.url);
  return Boolean(
    settings.host &&
      settings.port &&
      settings.name &&
      settings.user &&
      settings.region,
  );
}

export function createDatabasePoolConfig(
  settings: DatabaseSettings,
  signerFactory: RdsSignerFactory = defaultSignerFactory,
): PoolConfig {
  const common = {
    connectionTimeoutMillis: 5000,
    max: settings.authMode === 'iam' ? 5 : 10,
  };

  if (settings.authMode === 'password') {
    if (!settings.url) {
      throw new Error('Missing static database URL');
    }
    return { ...common, connectionString: settings.url };
  }

  if (!isDatabaseConfigured(settings)) {
    throw new Error('Incomplete IAM database configuration');
  }

  const signer = signerFactory({
    hostname: settings.host!,
    port: settings.port!,
    username: settings.user!,
    region: settings.region,
  });

  return {
    ...common,
    host: settings.host,
    port: settings.port,
    database: settings.name,
    user: settings.user,
    password: () => signer.getAuthToken(),
    ssl: { rejectUnauthorized: true },
  };
}
