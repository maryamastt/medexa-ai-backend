# Native PostgreSQL integration harness

The ten guarded provenance/RLS engine tests support a native, isolated PostgreSQL mode. This mode is opt-in and does not use Docker, Testcontainers, Docker Compose, WSL, a Windows PostgreSQL service, an existing cluster or a supplied database URL.

## Configuration

Two settings are new:

- `RCM_NATIVE_PG_INTEGRATION=1` explicitly requests native execution.
- `RCM_NATIVE_PG_BIN_DIR=<absolute path>` identifies one PostgreSQL 17.x `bin` directory.

The existing `RCM_DISPOSABLE_PG_INTEGRATION=1` setting remains the older Docker-only mode. The harness rejects simultaneous native and Docker settings. Ordinary test runs set neither flag and skip the ten engine tests.

On Windows, the configured directory must contain these executable files:

- `<bin-dir>\initdb.exe`
- `<bin-dir>\pg_ctl.exe`
- `<bin-dir>\postgres.exe`
- `<bin-dir>\psql.exe`

The harness runs each file directly with `--version` before registering an enabled integration suite. All four must report PostgreSQL major version 17; any 17.x minor is accepted. It does not search `PATH` or mix tools from different locations. A missing, non-executable, unknown-version or incompatible tool makes an explicitly requested native run fail with a non-zero exit and no silently skipped test bodies.

The child process environment is constructed from a small OS-only allowlist. It contains the configured binary directory and a test application name. It does not inherit `DATABASE_URL`, `AURORA_DATABASE_URL`, `TEST_DATABASE_URL`, `RLS_TEST_DATABASE_URL`, IAM/database host settings, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGSERVICE`, `PGPASSWORD`, a user profile or home directory. Node PostgreSQL clients use explicit loopback connection objects.

## Isolated lifecycle

Each invocation creates a unique `%TEMP%\medexa-rcm-native-pg-*` root and initializes a new data directory with `initdb`. It reserves an available IPv4 loopback port, then starts the new cluster through the configured `pg_ctl` with `listen_addresses=127.0.0.1` and Unix sockets disabled. A port race causes startup failure; there is no fallback to another server.

The harness records the exact root, data directory, postmaster PID, port and unique `medexa_rcm_native_<random>` database. It creates the existing test-only NOSUPERUSER/NOBYPASSRLS application role inside that disposable cluster and preserves the same ten SQL assertions.

Cleanup first closes the test clients, drops only the recorded database, stops only the server belonging to the recorded data directory, verifies that its `postmaster.pid` is gone, and recursively removes only the generated temp root after a strict path/prefix guard. If the server cannot be proven stopped, the directory is retained and cleanup fails clearly. No Windows service, existing cluster, volume or application database is stopped, reset or removed.

## Exact Windows command

After PostgreSQL 17.x native binaries become available, run from the repository root in a fresh PowerShell process:

```powershell
$env:RCM_NATIVE_PG_INTEGRATION = '1'
$env:RCM_NATIVE_PG_BIN_DIR = 'C:\Program Files\PostgreSQL\17\bin'
$env:RCM_DISPOSABLE_PG_INTEGRATION = '0'
$env:DATABASE_URL = ''
$env:AURORA_DATABASE_URL = ''
$env:TEST_DATABASE_URL = ''
$env:RLS_TEST_DATABASE_URL = ''
$env:PGHOST = ''
$env:PGPORT = ''
$env:PGDATABASE = ''
$env:PGUSER = ''
$env:PGSERVICE = ''
$env:PGPASSWORD = ''
npm.cmd test -- --runInBand src/commands/provenance-rls.postgres-integration.spec.ts
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Use the actual absolute native installation directory if it differs. Do not set the native flag until all required binaries are present. Protective refusal cases demonstrate rollback/zero writes; they do not represent successful production seeding or satisfy the full 718-row seeder's global identity-visibility gate.

## Current validation status

Native execution remains **NOT RUN** on this workstation because no required PostgreSQL binary, installation, service or local listener exists. Offline harness tests verify flag selection, binary/path/version enforcement, environment isolation, loopback/fresh-cluster source requirements and cleanup boundaries. The ten PostgreSQL bodies remain blocked until native PostgreSQL 17.x binaries are available.

The local offline run passed 14 harness tests and skipped the ten database bodies. A separate explicitly requested native invocation used the implemented settings and the expected installation path; it exited 1 during suite loading with `Native PostgreSQL prerequisite missing: C:\Program Files\PostgreSQL\17\bin\initdb.exe`, and Jest reported zero test bodies. That prerequisite refusal is harness evidence only, not PostgreSQL execution.
