import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from '../../ui/tests/helpers/transpile.mjs';

const source = readFileSync(new URL('../src/serviceWorkerRecovery.ts', import.meta.url), 'utf8');
const { outputText } = transpile(source, { format: 'cjs' });

function fixture({ controller = null, active = { state: 'activated' }, stored = false, secure = true, blockedStorage = false } = {}) {
  const storage = new Map(stored ? [['tako_sw_reload_attempted', '1']] : []);
  let reloads = 0;
  const worker = new EventTarget();
  worker.controller = controller;
  worker.register = async () => ({ active });
  const sessionStorage = {
    getItem: key => { if (blockedStorage) throw new Error('blocked'); return storage.get(key) ?? null; },
    setItem: (key, value) => { if (blockedStorage) throw new Error('blocked'); storage.set(key, value); },
    removeItem: key => storage.delete(key),
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, navigator: { serviceWorker: worker }, sessionStorage, window: { isSecureContext: secure, location: { reload: () => reloads++ } } });
  return { worker, storage, run: exports.registerHubWorker, reloads: () => reloads };
}

test('hard reload recovers an active worker once, then clears the guard once controlled', async () => {
  const f = fixture();
  await f.run();
  assert.equal(f.reloads(), 1);
  await f.run();
  assert.equal(f.reloads(), 1);
  f.worker.controller = {};
  f.worker.dispatchEvent(new Event('controllerchange'));
  assert.equal(f.storage.size, 0);
});

test('first installation, insecure context and blocked storage do not reload', async () => {
  for (const options of [{ active: null }, { secure: false }, { blockedStorage: true }]) {
    const f = fixture(options);
    await f.run();
    assert.equal(f.reloads(), 0);
  }
});
