/**
 * Dev-only: free TCP port before Nest binds (Windows nest --watch orphans).
 * Usage: node scripts/free-port.js [port]
 */
const { execSync } = require('child_process');

const port = Number(process.argv[2] || process.env.PORT || 8000);
if (!Number.isFinite(port) || port <= 0) process.exit(0);

const self = String(process.pid);
const portSuffix = `:${port}`;

function sleep(ms) {
  execSync(`ping -n ${Math.ceil(ms / 500) + 1} 127.0.0.1 > nul`, { stdio: 'ignore' });
}

function listeningPidsWindows() {
  let out = '';
  try {
    out = execSync('netstat -ano -p tcp', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    return new Set();
  }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    // Match :8000 but not :18000 — require delimiter after port
    if (!line.includes(`${portSuffix} `) && !line.endsWith(portSuffix)) continue;
    const parts = line.trim().split(/\s+/);
    const pid = parts[parts.length - 1];
    if (pid && /^\d+$/.test(pid) && pid !== '0' && pid !== self) pids.add(pid);
  }
  return pids;
}

function freeOnWindows() {
  for (let attempt = 1; attempt <= 6; attempt++) {
    const pids = listeningPidsWindows();
    if (!pids.size) return;

    for (const pid of pids) {
      try {
        // /T kills the whole tree — nest --watch leaves node children on :8000
        execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
        // eslint-disable-next-line no-console
        console.log(`[free-port] terminated pid tree ${pid} on ${portSuffix}`);
      } catch {
        /* already gone */
      }
    }

    sleep(400);
    if (!listeningPidsWindows().size) return;
  }

  const remaining = [...listeningPidsWindows()];
  if (remaining.length) {
    // eslint-disable-next-line no-console
    console.error(
      `[free-port] port ${port} still held by pid(s) ${remaining.join(', ')} — ` +
        `run: taskkill /PID ${remaining[0]} /T /F`,
    );
    process.exit(1);
  }
}

function freeOnUnix() {
  try {
    const out = execSync(`lsof -ti tcp:${port}`, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    for (const pid of out.split(/\s+/).filter(Boolean)) {
      if (pid === self) continue;
      try {
        process.kill(Number(pid), 'SIGTERM');
        // eslint-disable-next-line no-console
        console.log(`[free-port] terminated pid ${pid} on ${portSuffix}`);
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
