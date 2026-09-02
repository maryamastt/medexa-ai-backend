/**
 * Force local Docker Postgres for db:* scripts even when .env points at Aurora.
 */
const { execSync } = require('child_process');

const LOCAL_DATABASE_URL =
  'postgresql://medexa:medexa@localhost:5433/medexa';

process.env.DATABASE_URL = LOCAL_DATABASE_URL;
process.env.DB_AUTH_MODE = 'password';

const command = process.argv.slice(2).join(' ').trim();
if (!command) {
  console.error('Usage: node scripts/run-with-local-db.js <command>');
  process.exit(1);
}

console.log('Using local DATABASE_URL (localhost:5433/medexa)');
execSync(command, { stdio: 'inherit', env: process.env, shell: true });
