import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('Windows launcher restores module discovery through Node and preserves arguments and exit codes', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tako-powershell-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Emulate a PS7-specific path inherited through the intermediate Node process.
  const modules = path.join(root, 'PS7 Modules');
  fs.mkdirSync(modules);
  const input = path.join(root, 'input [draft].txt');
  fs.writeFileSync(input, 'abc');
  const probe = path.join(root, 'probe fixture.ps1');
  fs.writeFileSync(probe, "$ErrorActionPreference = 'Stop'\nif ($env:PSModulePath.Split(';') -contains $args[1]) { throw 'Inherited PS7 module path' }\n(Get-FileHash -LiteralPath $args[0] -Algorithm SHA256).Hash\n");
  const env = { ...process.env, PSModulePath: modules };
  const broken = spawnSync('powershell.exe', ['-NoProfile', '-File', probe, input, modules], { env, encoding: 'utf8' });
  assert.notEqual(broken.status, 0, 'direct launch must inherit the PS7 module path');
  assert.match(broken.stderr, /Inherited PS7 module path/);

  const launcher = fileURLToPath(new URL('./run-powershell.mjs', import.meta.url));
  const fixed = spawnSync(process.execPath, [launcher, probe, input, modules], { env, encoding: 'utf8' });
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.equal(fixed.stdout.trim().toLowerCase(), createHash('sha256').update('abc').digest('hex'));
  assert.equal(env.PSModulePath, modules, 'launcher must not change the parent environment');

  fs.writeFileSync(probe, 'exit 23\n');
  const failed = spawnSync(process.execPath, [launcher, probe], { env, encoding: 'utf8' });
  assert.equal(failed.status, 23, failed.stderr);
});
