import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanupDevProcesses } from './stop-dev-processes.mjs';

const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: node scripts/run-powershell.mjs <script.ps1> [arguments]');
  process.exit(1);
}

// Windows PowerShell must construct its own module path, independent of PS7.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'));
if (path.basename(args[0]).toLowerCase() !== 'dev-desktop.ps1') {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args], { env, stdio: 'inherit' });
  if (result.error) console.error(`Unable to start Windows PowerShell: ${result.error.message}`);
  process.exit(result.status ?? 1);
}

const tempDir = await mkdtemp(path.join(os.tmpdir(), 'tako-dev-processes-'));
env.TAKO_DEV_PROCESS_FILE = path.join(tempDir, 'processes.json');
const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args], { env, stdio: 'inherit' });
let interrupted = false;
process.on('SIGINT', () => {
  interrupted = true;
  // Stop the launcher before reading its process list, so it cannot start
  // another child while cleanup is running.
  if (child.exitCode === null) child.kill();
});
const result = await new Promise(resolve => {
  child.once('error', error => resolve({ error }));
  child.once('exit', code => resolve({ code }));
});
let processes = {};
try { processes = JSON.parse((await readFile(env.TAKO_DEV_PROCESS_FILE, 'utf8')).replace(/^\uFEFF/, '')); } catch { /* Startup may not have reached process creation. */ }
await cleanupDevProcesses(processes);
await rm(tempDir, { recursive: true, force: true });
if (result.error) console.error(`Unable to start Windows PowerShell: ${result.error.message}`);
process.exitCode = interrupted ? 130 : (result.code ?? 1);
