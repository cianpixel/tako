import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const { outputText } = transpile(
  readFileSync(new URL('../src/utils/terminalInput.ts', import.meta.url), 'utf8'),
  { format: 'esm' },
);
const { attachTerminalInput, encodeTerminalInput } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

function event() {
  const listeners = new Set();
  return {
    subscribe(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    fire(data) { for (const listener of listeners) listener(data); },
    get count() { return listeners.size; },
  };
}

test('typing/paste markers apply only to the corresponding data, never the next protocol reply', () => {
  const input = event(), data = event(), binary = event(), sent = [];
  const binding = attachTerminalInput({
    _core: { coreService: { onUserInput: input.subscribe } }, onData: data.subscribe, onBinary: binary.subscribe,
  }, (...args) => sent.push(args));
  data.fire('\x1b[1;1R');
  input.fire(); data.fire('x');
  data.fire('\x1b[?1;2c');
  input.fire(); data.fire('\x1b[200~paste\x1b[201~');
  data.fire('\x1b]11;rgb:2828/2c2c/3434\x1b\\');
  assert.deepEqual(sent.map(([, user]) => user), [false, true, false, true, false]);
  binding.dispose();
  assert.equal(input.count, 0);
  assert.equal(data.count, 0);
  assert.equal(binary.count, 0);
});

test('missing xterm input marker fails closed rather than treating protocol replies as typing', () => {
  const data = event(), sent = [];
  const binding = attachTerminalInput({ onData: data.subscribe, onBinary: event().subscribe }, (...args) => sent.push(args));
  data.fire('\x1b[1;1R');
  assert.deepEqual(sent, [['\x1b[1;1R', false]]);
  binding.dispose();
});

test('legacy mouse reports are deliberate input and preserve raw coordinate bytes', () => {
  const input = event(), data = event(), binary = event(), sent = [];
  const binding = attachTerminalInput({
    _core: { coreService: { onUserInput: input.subscribe } },
    onData: data.subscribe, onBinary: binary.subscribe,
  }, (value, user, raw) => sent.push({ bytes: [...encodeTerminalInput(value, raw)], user }));
  binary.fire('\x1b[M\x60\xc8\xff');
  data.fire('\x1b[1;1R');
  input.fire(); data.fire('tiếng Việt');
  assert.deepEqual(sent[0], { bytes: [27, 91, 77, 96, 200, 255], user: true });
  assert.equal(sent[1].user, false, 'mouse input must not mark the next protocol reply as typing');
  assert.deepEqual(sent[2], { bytes: [...new TextEncoder().encode('tiếng Việt')], user: true });
  binding.dispose();
  assert.equal(binary.count, 0);
});
