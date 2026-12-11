import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

const source = transpile(readFileSync(new URL('../src/utils/desktopAuth.ts', import.meta.url), 'utf8'), { format: 'cjs' }).outputText;

test('desktop authentication coalesces concurrent handshakes and does not persist the credential', async () => {
  let calls = 0;
  let resolveSession;
  const window = { takoDesktop: { DesktopSession: () => { calls++; return new Promise(resolve => { resolveSession = resolve; }); } } };
  const requests = [];
  const exports = {};
  vm.runInNewContext(source, { exports, window, fetch: async (path, options) => { requests.push({ path, options }); return { ok: true }; }, Promise, Error });
  const first = exports.authenticateDesktop();
  const second = exports.authenticateDesktop();
  assert.equal(first, second);
  resolveSession('fixture-session');
  await first;
  assert.equal(calls, 1);
  assert.equal(requests[0].path, '/auth/desktop');
  assert.equal(requests[0].options.headers['X-Tako-Desktop-Session'], 'fixture-session');
  assert.equal(requests[0].options.credentials, 'include');
});

test('browser sessions skip desktop authentication', async () => {
  const exports = {};
  vm.runInNewContext(source, { exports, window: {}, fetch: () => { throw Error('unexpected fetch'); }, Promise, Error });
  await exports.authenticateDesktop();
});

test('a failed handshake can be retried', async () => {
  let calls = 0;
  const exports = {};
  const window = { takoDesktop: { DesktopSession: async () => 'fixture-session' } };
  vm.runInNewContext(source, { exports, window, fetch: async () => ({ ok: ++calls > 1 }), Promise, Error });
  await assert.rejects(exports.authenticateDesktop(), /Could not connect/);
  await exports.authenticateDesktop();
  assert.equal(calls, 2);
});
