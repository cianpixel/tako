import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cachedBuild } from './build-cache.mjs';

test('build cache verifies content, output integrity and environment; failures never become hits', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tako-build-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  const source = path.join(root, 'src/input.txt');
  const output = path.join(root, 'bundle.txt');
  fs.writeFileSync(source, 'first');
  let calls = 0;
  const options = {
    root,
    inputs: ['src', 'optional.env'],
    outputs: ['bundle.txt'],
    cacheFile: path.join(root, 'cache/state.json'),
    salt: 'toolchain-1',
    build() {
      calls++;
      fs.writeFileSync(output, fs.readFileSync(source));
    },
  };
  assert.equal(await cachedBuild(options), true);
  assert.equal(await cachedBuild(options), false);
  assert.equal(calls, 1);
  // Same timestamp/length still invalidates: timestamps alone are insufficient.
  const timestamp = fs.statSync(source).mtime;
  fs.writeFileSync(source, 'other');
  fs.utimesSync(source, timestamp, timestamp);
  assert.equal(await cachedBuild(options), true);
  fs.writeFileSync(output, 'corrupt');
  assert.equal(await cachedBuild(options), true);
  fs.rmSync(output);
  assert.equal(await cachedBuild(options), true);
  fs.writeFileSync(path.join(root, 'src/added.txt'), 'new import');
  assert.equal(await cachedBuild(options), true);
  fs.rmSync(path.join(root, 'src/added.txt'));
  assert.equal(await cachedBuild(options), true);
  fs.writeFileSync(path.join(root, 'optional.env'), 'build configuration');
  assert.equal(await cachedBuild(options), true);
  assert.equal(await cachedBuild({ ...options, salt: 'toolchain-2' }), true);
  assert.equal(await cachedBuild({ ...options, force: true }), true);
  await assert.rejects(
    cachedBuild({
      ...options,
      force: true,
      build() {
        throw Error('failed');
      },
    }),
    /failed/,
  );
  assert.equal(await cachedBuild(options), true);
});

test('changing inputs while a build runs never records a reusable result', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tako-build-race-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  fs.writeFileSync(source, 'before');
  const options = {
    root,
    inputs: ['source'],
    outputs: ['bundle'],
    cacheFile: path.join(root, 'cache.json'),
    build() {
      fs.writeFileSync(source, 'during');
      fs.writeFileSync(path.join(root, 'bundle'), 'before');
    },
  };
  await cachedBuild(options);
  assert.equal(fs.existsSync(options.cacheFile), false);
});
