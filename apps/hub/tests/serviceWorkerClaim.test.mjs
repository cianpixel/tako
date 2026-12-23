import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

test('only a top-level Hub page can request that the active worker claims clients', async () => {
  const listeners = new Map();
  let claims = 0;
  vm.runInNewContext(source, { URL, self: {
    location: { origin: 'https://hub.example' },
    clients: { claim: async () => { claims++; } },
    addEventListener: (type, handler) => listeners.set(type, handler),
  } });
  const send = async source => {
    let waiting;
    listeners.get('message')({ data: { type: 'TAKO_SW_CLAIM' }, source, waitUntil: promise => { waiting = promise; } });
    await waiting;
  };
  await send(null);
  await send({ frameType: 'nested', url: 'https://hub.example/__tako_host_ui/test/' });
  await send({ frameType: 'top-level', url: 'https://other.example/' });
  assert.equal(claims, 0);
  await send({ frameType: 'top-level', url: 'https://hub.example/' });
  assert.equal(claims, 1);
});
