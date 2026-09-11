import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { Client, type ClientConfig } from 'pg';

export const NATIVE_POSTGRES_INTEGRATION_FLAG = 'RCM_NATIVE_PG_INTEGRATION';
export const NATIVE_POSTGRES_BIN_DIR = 'RCM_NATIVE_PG_BIN_DIR';
export const NATIVE_POSTGRES_REQUIRED_MAJOR = 17;
export const NATIVE_POSTGRES_TOOLS = ['initdb', 'pg_ctl', 'postgres', 'psql'] as const;

export type PostgresIntegrationMode = 'disabled' | 'docker' | 'native';
export type NativePostgresTool = typeof NATIVE_POSTGRES_TOOLS[number];
export type NativePostgresBinaries = Record<NativePostgresTool, string>;

type NativeBinaryDependencies = {
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  version?: (path: string, env: NodeJS.ProcessEnv) => string;
};

export function postgresIntegrationMode(env: NodeJS.ProcessEnv = process.env): PostgresIntegrationMode {
  const docker = env.RCM_DISPOSABLE_PG_INTEGRATION === '1';
  const native = env[NATIVE_POSTGRES_INTEGRATION_FLAG] === '1';
  if (docker && native) throw new Error('Choose one PostgreSQL integration mode; Docker and native cannot both be enabled');
  return native ? 'native' : docker ? 'docker' : 'disabled';
}

/** Contains no inherited database URL, PG connection variable, IAM setting or user profile. */
export function nativePostgresProcessEnv(binDir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = {};
  for (const name of ['SystemRoot', 'WINDIR', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (env[name] !== undefined) child[name] = env[name];
  }
  child.PATH = binDir;
  child.Path = binDir;
  child.PGAPPNAME = 'medexa_rcm_native_disposable_integration';
  return child;
}

function defaultVersion(path: string, env: NodeJS.ProcessEnv): string {
  return execFileSync(path, ['--version'], {
    encoding: 'utf8', timeout: 10_000, env, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function resolveNativePostgresBinaries(
  env: NodeJS.ProcessEnv = process.env,
  dependencies: NativeBinaryDependencies = {},
): NativePostgresBinaries {
  const configured = env[NATIVE_POSTGRES_BIN_DIR]?.trim();
  if (!configured) throw new Error(`${NATIVE_POSTGRES_BIN_DIR} must name the PostgreSQL 17 bin directory`);
  if (!isAbsolute(configured)) throw new Error(`${NATIVE_POSTGRES_BIN_DIR} must be an absolute path`);
  const binDir = resolve(configured);
  const platform = dependencies.platform ?? process.platform;
  const extension = platform === 'win32' ? '.exe' : '';
  const fileExists = dependencies.exists ?? existsSync;
  const readVersion = dependencies.version ?? defaultVersion;
  const processEnv = nativePostgresProcessEnv(binDir, env);
  const binaries = Object.fromEntries(
    NATIVE_POSTGRES_TOOLS.map((tool) => [tool, join(binDir, `${tool}${extension}`)]),
  ) as NativePostgresBinaries;
  for (const tool of NATIVE_POSTGRES_TOOLS) {
    const path = binaries[tool];
    if (!fileExists(path)) throw new Error(`Native PostgreSQL prerequisite missing: ${path}`);
    let output: string;
    try {
      output = readVersion(path, processEnv);
    } catch {
      throw new Error(`Native PostgreSQL prerequisite is not executable: ${path}`);
    }
    const match = /PostgreSQL\)?\s+(\d+)(?:\.\d+)?/i.exec(output);
    if (!match || Number(match[1]) !== NATIVE_POSTGRES_REQUIRED_MAJOR) {
      throw new Error(`${tool} must be PostgreSQL ${NATIVE_POSTGRES_REQUIRED_MAJOR}.x from ${binDir}`);
    }
  }
  return binaries;
}

function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not reserve an IPv4 loopback port')));
        return;
      }
      server.close((error) => error ? reject(error) : resolvePort(address.port));
    });
  });
}

function runNative(
  binary: string,
  args: string[],
  binDir: string,
  timeout: number,
): string {
  try {
    return execFileSync(binary, args, {
      encoding: 'utf8', timeout, env: nativePostgresProcessEnv(binDir),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error(`Native disposable PostgreSQL command failed: ${basename(binary)}`);
  }
}

export function assertOwnedNativePostgresRoot(root: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTemp = `${resolve(tmpdir())}${sep}`;
  if (!resolvedRoot.startsWith(resolvedTemp)
    || !basename(resolvedRoot).startsWith('medexa-rcm-native-pg-')) {
    throw new Error('Refusing cleanup outside the recorded disposable PostgreSQL directory');
  }
}

async function waitForPostgres(config: ClientConfig): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const client = new Client(config);
    try {
      await client.connect();
      await client.end();
      return;
    } catch {
      await client.end().catch(() => undefined);
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  throw new Error('New native disposable PostgreSQL cluster did not become ready');
}

export type NativePostgresResource = {
  rootDirectory: string;
  dataDirectory: string;
  database: string;
  port: number;
  processId: number;
  password: string;
  clientConfig: ClientConfig;
  cleanup: () => Promise<void>;
};

export async function createNativePostgresResource(
  binaries: NativePostgresBinaries,
): Promise<NativePostgresResource> {
  const binDir = resolve(binaries.postgres, '..');
  const rootDirectory = mkdtempSync(join(tmpdir(), 'medexa-rcm-native-pg-'));
  assertOwnedNativePostgresRoot(rootDirectory);
  const dataDirectory = join(rootDirectory, 'data');
  const logPath = join(rootDirectory, 'postgres.log');
  const suffix = randomBytes(8).toString('hex');
  const database = `medexa_rcm_native_${suffix}`;
  const password = randomBytes(24).toString('hex');
  const port = await reserveLoopbackPort();
  let processId = 0;

  const stopAndRemove = async (): Promise<void> => {
    assertOwnedNativePostgresRoot(rootDirectory);
    let cleanupError: Error | null = null;
    if (existsSync(join(dataDirectory, 'postmaster.pid'))) {
      try {
        runNative(binaries.pg_ctl, ['stop', '--pgdata', dataDirectory, '--mode=fast', '--wait', '--timeout=30'], binDir, 40_000);
      } catch (error) {
        cleanupError = error as Error;
      }
    }
    if (existsSync(join(dataDirectory, 'postmaster.pid'))) {
      throw cleanupError ?? new Error('Disposable PostgreSQL process is still running; temporary directory retained');
    }
    rmSync(rootDirectory, { recursive: true, force: false });
    if (cleanupError) throw cleanupError;
  };

  try {
    runNative(binaries.initdb, [
      '--pgdata', dataDirectory,
      '--username=postgres',
      '--encoding=UTF8',
      '--no-locale',
      '--auth-local=trust',
      '--auth-host=trust',
    ], binDir, 60_000);
    runNative(binaries.pg_ctl, [
      'start', '--pgdata', dataDirectory, '--log', logPath,
      '--options', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`,
      '--wait', '--timeout=30',
    ], binDir, 40_000);
    const pidText = readFileSync(join(dataDirectory, 'postmaster.pid'), 'utf8').split(/\r?\n/, 1)[0];
    processId = Number(pidText);
    if (!Number.isInteger(processId) || processId <= 0) throw new Error('Disposable PostgreSQL process ID is unavailable');

    const maintenanceConfig: ClientConfig = {
      host: '127.0.0.1', port, database: 'postgres', user: 'postgres', ssl: false,
      connectionTimeoutMillis: 1_000,
      application_name: 'medexa_rcm_native_disposable_setup',
      options: '-c statement_timeout=15000 -c search_path=public',
    };
    await waitForPostgres(maintenanceConfig);
    const maintenance = new Client(maintenanceConfig);
    try {
      await maintenance.connect();
      await maintenance.query(`CREATE DATABASE "${database}"`);
    } finally {
      await maintenance.end().catch(() => undefined);
    }

    let cleaned = false;
    return {
      rootDirectory, dataDirectory, database, port, processId, password,
      clientConfig: { ...maintenanceConfig, database },
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        const maintenance = new Client(maintenanceConfig);
        try {
          await maintenance.connect();
          await maintenance.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        } finally {
          await maintenance.end().catch(() => undefined);
          await stopAndRemove();
        }
      },
    };
  } catch (error) {
    try {
      await stopAndRemove();
    } catch {
      throw new Error(`Native disposable PostgreSQL setup and scoped cleanup failed; retained ${rootDirectory}; recorded PID=${processId || 'unavailable'}`);
    }
    throw error;
  }
}
