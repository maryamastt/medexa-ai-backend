/**
 * Waits for the docker-compose postgres service to accept connections.
 * Used by `npm run db:setup` on Windows/macOS/Linux.
 */
const { execSync } = require('child_process');

const MAX_ATTEMPTS = 45;
const SLEEP_MS = 1000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
  try {
    execSync(
      'docker compose exec -T postgres pg_isready -U medexa -d medexa',
      { stdio: 'pipe' },
    );
    console.log('PostgreSQL is ready.');
    process.exit(0);
  } catch {
    if (attempt === MAX_ATTEMPTS) break;
    process.stdout.write(`Waiting for PostgreSQL (${attempt}/${MAX_ATTEMPTS})...\n`);
    sleep(SLEEP_MS);
  }
}

console.error(
  'PostgreSQL did not become ready in time. Run `docker compose logs postgres` to inspect.',
);
process.exit(1);
