/**
 * Dev-only: free TCP port before Nest binds (Windows nest --watch orphans).
 * Usage: node scripts/free-port.js [port]
 */
const { execSync } = require('child_process');

const port = Number(process.argv[2] || process.env.PORT || 8000);
if (!Number.isFinite(port) || port <= 0) process.exit(0);

const self = String(process.pid);

function freeOnWindows() {
  let out = '';
  try {
    out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  } catch {
    return;
  }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const parts = line.trim().split(/\s+/);
    const pid = parts[parts.length - 1];
    if (pid && /^\d+$/.test(pid) && pid !== self) pids.add(pid);
  }
  for (const pid of pids) {
    try {
      execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
      // eslint-disable-next-line no-console
      console.log(`[free-port] terminated pid ${pid} on :${port}`);
    } catch {
      /* already gone */
    }
  }
}

function freeOnUnix() {
  try {
    const out = execSync(`lsof -ti tcp:${port}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    for (const pid of out.split(/\s+/).filter(Boolean)) {
      if (pid === self) continue;
      try {
        process.kill(Number(pid), 'SIGTERM');
        // eslint-disable-next-line no-console
        console.log(`[free-port] terminated pid ${pid} on :${port}`);
      } catch {
        /* already gone */
      }
    }
  } catch {
    /* nothing listening */
  }
}

if (process.platform === 'win32') freeOnWindows();
else freeOnUnix();
