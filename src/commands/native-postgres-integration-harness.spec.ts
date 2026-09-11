import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import {
  NATIVE_POSTGRES_BIN_DIR,
  NATIVE_POSTGRES_INTEGRATION_FLAG,
  NATIVE_POSTGRES_REQUIRED_MAJOR,
  NATIVE_POSTGRES_TOOLS,
  assertOwnedNativePostgresRoot,
  nativePostgresProcessEnv,
  postgresIntegrationMode,
  resolveNativePostgresBinaries,
} from './native-postgres-integration-harness';

describe('native disposable PostgreSQL integration configuration (offline)', () => {
  const binDir = process.platform === 'win32' ? 'C:\\PostgreSQL\\17\\bin' : '/opt/postgresql/17/bin';
  const version = (path: string) => `${path} (PostgreSQL) 17.7`;

  it('uses a distinct, explicit native opt-in and rejects simultaneous modes', () => {
    expect(postgresIntegrationMode({})).toBe('disabled');
    expect(postgresIntegrationMode({ RCM_DISPOSABLE_PG_INTEGRATION: '1' })).toBe('docker');
    expect(postgresIntegrationMode({ [NATIVE_POSTGRES_INTEGRATION_FLAG]: '1' })).toBe('native');
    expect(() => postgresIntegrationMode({
      RCM_DISPOSABLE_PG_INTEGRATION: '1', [NATIVE_POSTGRES_INTEGRATION_FLAG]: '1',
    })).toThrow('cannot both be enabled');
  });

  it('requires all tools from the configured absolute directory and PostgreSQL 17.x', () => {
    const seen: string[] = [];
    const binaries = resolveNativePostgresBinaries({ [NATIVE_POSTGRES_BIN_DIR]: binDir }, {
      platform: process.platform,
      exists: (path) => { seen.push(path); return true; },
      version,
    });
    expect(Object.keys(binaries)).toEqual(NATIVE_POSTGRES_TOOLS);
    expect(seen).toEqual(Object.values(binaries));
    for (const binary of Object.values(binaries)) expect(binary.startsWith(resolve(binDir))).toBe(true);
    expect(NATIVE_POSTGRES_REQUIRED_MAJOR).toBe(17);
  });

  it.each(NATIVE_POSTGRES_TOOLS)('fails clearly when required %s is absent', (missing) => {
    expect(() => resolveNativePostgresBinaries({ [NATIVE_POSTGRES_BIN_DIR]: binDir }, {
      platform: process.platform,
      exists: (path) => !path.endsWith(`${missing}${process.platform === 'win32' ? '.exe' : ''}`),
      version,
    })).toThrow(`prerequisite missing`);
  });

  it.each(['', 'relative/postgres/bin'])('rejects missing or non-absolute binary directory %s', (configured) => {
    expect(() => resolveNativePostgresBinaries({ [NATIVE_POSTGRES_BIN_DIR]: configured }, {
      exists: () => true, version,
    })).toThrow(NATIVE_POSTGRES_BIN_DIR);
  });

  it.each(['16.9', '18.0', 'unknown'])('rejects incompatible or unknown tool version %s', (reported) => {
    expect(() => resolveNativePostgresBinaries({ [NATIVE_POSTGRES_BIN_DIR]: binDir }, {
      exists: () => true,
      version: (path) => `${path} (PostgreSQL) ${reported}`,
    })).toThrow('must be PostgreSQL 17.x');
  });

  it('constructs a minimal process environment with no inherited DB URL, IAM, PG target or profile', () => {
    const child = nativePostgresProcessEnv(binDir, {
      SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp',
      DATABASE_URL: 'must-not-pass', AURORA_DATABASE_URL: 'must-not-pass',
      TEST_DATABASE_URL: 'must-not-pass', DB_AUTH_MODE: 'iam', DB_HOST: 'remote',
      PGHOST: 'remote', PGPORT: '5432', PGDATABASE: 'application', PGUSER: 'application',
      USERPROFILE: 'must-not-pass', HOME: 'must-not-pass',
    });
    expect(child).toEqual({
      SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', PATH: binDir, Path: binDir,
      PGAPPNAME: 'medexa_rcm_native_disposable_integration',
    });
  });

  it('permits cleanup only beneath the OS temp directory with the generated prefix', () => {
    const owned = join(resolve(tmpdir()), 'medexa-rcm-native-pg-offline-fixture');
    expect(() => assertOwnedNativePostgresRoot(owned)).not.toThrow();
    expect(() => assertOwnedNativePostgresRoot(resolve(tmpdir()))).toThrow('Refusing cleanup');
    expect(() => assertOwnedNativePostgresRoot(join(resolve(tmpdir()), 'other-test'))).toThrow('Refusing cleanup');
    expect(() => assertOwnedNativePostgresRoot(resolve(process.cwd()))).toThrow('Refusing cleanup');
  });

  it('defines a fresh-cluster native branch with loopback-only startup and dedicated database cleanup', () => {
    const source = readFileSync(resolve('src/commands/native-postgres-integration-harness.ts'), 'utf8');
    expect(source).toContain("mkdtempSync(join(tmpdir(), 'medexa-rcm-native-pg-'))");
    expect(source).toContain("'--options', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=`");
    expect(source).toContain('CREATE DATABASE');
    expect(source).toContain('DROP DATABASE IF EXISTS');
    expect(source).toContain("readFileSync(join(dataDirectory, 'postmaster.pid')");
    expect(source).not.toMatch(/DATABASE_URL|AURORA_DATABASE_URL|TEST_DATABASE_URL|RLS_TEST_DATABASE_URL/);
  });
});
