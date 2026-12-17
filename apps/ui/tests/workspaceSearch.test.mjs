import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const source = readFileSync(new URL('../src/api/client.ts', import.meta.url), 'utf8');
const { outputText } = transpile(source, { format: 'esm' });

test('content search handles empty legacy responses and preserves matching results', async t => {
  // Replace descriptors without invoking Node's lazy browser-storage getters.
  for (const [key, storage] of Object.entries({
    sessionStorage: { getItem: () => 'test-client' },
    localStorage: { getItem: () => null },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: storage });
    t.after(() => original
      ? Object.defineProperty(globalThis, key, original)
      : Reflect.deleteProperty(globalThis, key));
  }
  // Client imports the shared transport now. This test covers response shape,
  // with HTTP delegated to the fetch mock rather than constructing a PC session.
  const transport = `data:text/javascript;base64,${Buffer.from("export const p2pSession={isActive:()=>false,getState:()=>({})};export const takoFetch=(...args)=>fetch(...args);").toString('base64')}`;
  const desktopAuthSource = readFileSync(new URL('../src/utils/desktopAuth.ts', import.meta.url), 'utf8');
  const desktopAuth = `data:text/javascript;base64,${Buffer.from(transpile(desktopAuthSource, { format: 'esm' }).outputText).toString('base64')}`;
  const revealSource = readFileSync(new URL('../src/utils/localFileReveal.ts', import.meta.url), 'utf8');
  const revealCompiled = transpile(revealSource, { format: 'esm' }).outputText
    .replace(/(['"])\.\.\/p2p\/p2pSession\1/, JSON.stringify(transport));
  const reveal = `data:text/javascript;base64,${Buffer.from(revealCompiled).toString('base64')}`;
  const compiled = outputText
    .replace(/(['"])\.\.\/p2p\/p2pSession\1/, JSON.stringify(transport))
    .replace(/(['"])\.\.\/utils\/desktopAuth\1/, JSON.stringify(desktopAuth))
    .replace(/(['"])\.\.\/utils\/localFileReveal\1/, JSON.stringify(reveal));
  const { api } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
  const file = { path: 'notes.txt', matches: [{ line: 1, column: 1, length: 5, line_content: 'hello' }] };
  for (const files of [null, undefined, [], [file]]) {
    const payload = { files, total_matches: files?.length ?? 0, total_files: files?.length ?? 0, truncated: false, duration_ms: 1 };
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
    const result = await api.workspaceSearch('C:/workspace', 'hello');
    // These are the operations used by FileExplorerPanel's empty state and results.
    assert.equal(result.files.length, files?.length ?? 0);
    assert.deepEqual(result.files.map(f => f.path), files?.map(f => f.path) ?? []);
    assert.equal(result.total_matches, payload.total_matches);
    assert.equal(result.duration_ms, 1);
    fetchMock.mock.restore();
  }
});
