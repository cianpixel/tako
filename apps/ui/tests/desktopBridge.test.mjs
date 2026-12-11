import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

const source = transpile(
  readFileSync(new URL('../src/utils/desktopBridge.ts', import.meta.url), 'utf8'),
  { format: 'cjs' },
).outputText;
function fixture(origin = 'http://127.0.0.1:5173', frame = false) {
  const window = new EventTarget();
  window.parent = frame ? {} : window;
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  const sent = [];
  const messages = [];
  const dropped = [];
  window.chrome = {
    webview: {
      postMessage: (text) => {
        messages.push(text);
        if (text.startsWith('tako:desktop:')) sent.push(JSON.parse(text.slice('tako:desktop:'.length)));
      },
      postMessageWithAdditionalObjects: (message, files) => dropped.push({ message, files }),
    },
  };
  const document = new EventTarget();
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    window,
    document,
    location: { origin },
    Map,
    Promise,
    Error,
    Array,
  });
  exports.installDesktopBridge();
  const reply = (detail) => {
    const event = new Event('tako:desktop-response');
    event.detail = detail;
    window.dispatchEvent(event);
  };
  return { window, document, sent, reply, dropped, messages };
}
test('Wails 3 bridge matches native replies and errors to pending calls', async () => {
  const f = fixture();
  const folder = f.window.takoDesktop.PickFolder();
  const url = f.window.takoDesktop.OpenURL('https://example.com');
  const rejected = assert.rejects(url, /unsupported link/);
  f.reply({ id: f.sent[1].id, error: 'unsupported link' });
  f.reply({ id: f.sent[0].id, value: 'C:\\Workspace' });
  assert.equal(await folder, 'C:\\Workspace');
  await rejected;
  const notify = f.window.takoDesktop.ShowNotification('Done', 'Finished', true);
  assert.deepEqual(f.sent[2].args, ['Done', 'Finished', true, '']);
  f.reply({ id: f.sent[2].id, value: null });
  await notify;
});
test('Hub pages and child frames never expose native methods', () => {
  assert.equal(fixture('https://hub.example').window.takoDesktop, undefined);
  assert.equal(fixture('http://localhost:5173', true).window.takoDesktop, undefined);
});
test('desktop session uses the native bridge', async () => {
  const f = fixture('http://127.0.0.1:47821');
  const session = f.window.takoDesktop.DesktopSession();
  assert.equal(f.messages[0], 'wails:runtime:ready');
  assert.match(f.messages[1], /^tako:desktop:/);
  assert.equal(f.sent[0].method, 'DesktopSession');
  f.reply({ id: f.sent[0].id, value: 'fixture-session' });
  assert.equal(await session, 'fixture-session');
});
