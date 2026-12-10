import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupDevProcesses } from './stop-dev-processes.mjs';

test('stops the owned desktop, Vite and daemon through its authenticated shutdown API', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tako-dev-test-'));
  const daemonJsonPath = path.join(dir, 'daemon.json');
  const desktop = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const vite = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const daemon = spawn(process.execPath, ['-e', `
    const http = require('http'); const fs = require('fs');
    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/api/v1/daemon/stop' || req.headers.authorization !== 'Bearer fixture-token') { res.writeHead(403).end(); return; }
      fs.writeFileSync(process.argv[2], 'graceful'); res.end('ok'); server.close(() => process.exit(0));
    });
    server.listen(0, '127.0.0.1', () => {
      fs.writeFileSync(process.argv[1], JSON.stringify({pid:process.pid,addr:'127.0.0.1:'+server.address().port,local_token:'fixture-token'}));
      process.stdout.write('ready\\n');
    });
  `, daemonJsonPath, path.join(dir, 'stopped')], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  t.after(async () => {
    for (const child of [desktop, vite, daemon]) if (child.exitCode === null) child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  await once(daemon.stdout, 'data');
  const exits = [desktop, vite, daemon].map(child => once(child, 'exit'));
  await cleanupDevProcesses({ desktopPid: desktop.pid, vitePid: vite.pid, daemonPid: daemon.pid, daemonJsonPath });
  await Promise.all(exits);
  assert.equal(await readFile(path.join(dir, 'stopped'), 'utf8'), 'graceful');
});

test('does not send a shutdown request to a daemon belonging to another process', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tako-dev-test-'));
  const daemonJsonPath = path.join(dir, 'daemon.json');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(async () => { if (child.exitCode === null) child.kill(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(daemonJsonPath, JSON.stringify({ pid: process.pid, addr: '127.0.0.1:1', local_token: 'not-ours' }));
  const exit = once(child, 'exit');
  await cleanupDevProcesses({ daemonPid: child.pid, daemonJsonPath });
  await exit;
});
