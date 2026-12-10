import { readFile } from 'node:fs/promises';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function stop(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return;
  try { process.kill(pid); } catch (error) { if (error.code !== 'ESRCH') console.error(`Could not stop dev process ${pid}: ${error.message}`); }
}

// Never send a stop request to a daemon owned by a different process.
export async function cleanupDevProcesses({ desktopPid, vitePid, daemonPid, daemonJsonPath } = {}) {
  stop(desktopPid);
  stop(vitePid);
  if (!Number.isSafeInteger(daemonPid) || daemonPid <= 0) return;
  let graceful = false;
  try {
    const info = JSON.parse(await readFile(daemonJsonPath, 'utf8'));
    const url = new URL(`http://${info.addr}`);
    if (info.pid === daemonPid && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && info.local_token) {
      const response = await fetch(new URL('/api/v1/daemon/stop', url), {
        method: 'POST', headers: { Authorization: `Bearer ${info.local_token}` }, signal: AbortSignal.timeout(2500),
      });
      graceful = response.ok;
    }
  } catch { /* The daemon may have exited before writing its metadata. */ }
  if (graceful) for (let i = 0; i < 40 && alive(daemonPid); i++) await sleep(100);
  if (alive(daemonPid)) stop(daemonPid);
}
