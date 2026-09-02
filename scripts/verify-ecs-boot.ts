/**
 * Simulates ECS Fargate boot (production + IAM DB config) without AWS/RDS.
 * Usage: npm run verify:ecs-boot
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const port = 3100;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'production',
  PORT: String(port),
  AWS_REGION: 'us-east-1',
  AWS_DEFAULT_REGION: 'us-east-1',
  API_PREFIX: 'api/v1',
  DB_AUTH_MODE: 'iam',
  DB_HOST: 'database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com',
  DB_PORT: '5432',
  DB_NAME: 'postgres',
  DB_USER: 'postgres',
  TYPEORM_MIGRATIONS_RUN: 'false',
  PHI_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PHI_HMAC_KEY: randomBytes(32).toString('base64'),
  REDIS_URL: '',
  RECON_ENABLE_QUEUE_CONSUMER: 'false',
};

const child = spawn(process.execPath, ['dist/main.js'], {
  cwd: process.cwd(),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stdout = '';
let stderr = '';
child.stdout?.on('data', (chunk) => {
  stdout += String(chunk);
  process.stdout.write(chunk);
});
child.stderr?.on('data', (chunk) => {
  stderr += String(chunk);
  process.stderr.write(chunk);
});

const deadlineMs = 45_000;
const started = Date.now();

async function probe(): Promise<void> {
  while (Date.now() - started < deadlineMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`);
      const body = await res.text();
      if (res.status === 200 && body.includes('"status":"ok"')) {
        // eslint-disable-next-line no-console
        console.log(`\n[verify:ecs-boot] PASS ready in ${Date.now() - started}ms`);
        child.kill('SIGTERM');
        process.exit(0);
      }
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // eslint-disable-next-line no-console
  console.error('\n[verify:ecs-boot] FAIL — /api/v1/health/ready not healthy in time');
  // eslint-disable-next-line no-console
  console.error('--- stdout tail ---\n', stdout.slice(-4000));
  // eslint-disable-next-line no-console
  console.error('--- stderr tail ---\n', stderr.slice(-4000));
  child.kill('SIGKILL');
  process.exit(1);
}

child.on('exit', (code, signal) => {
  if (Date.now() - started < deadlineMs - 1000) {
    // eslint-disable-next-line no-console
    console.error(
      `\n[verify:ecs-boot] FAIL — process exited early code=${code ?? 'null'} signal=${signal ?? 'null'}`,
    );
    process.exit(code === 0 ? 1 : code ?? 1);
  }
});

void probe();
