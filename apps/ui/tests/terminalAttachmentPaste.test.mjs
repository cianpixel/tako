import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';
const compiled = transpile(
  readFileSync(new URL('../src/utils/terminalAttachmentPaste.ts', import.meta.url), 'utf8'),
  { format: 'esm' },
).outputText;
const { terminalAttachmentPaste } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
);
test('multiple phone images become separate paste events without whitespace inside their paths', () => {
  const paths = [
    'C:\\Users\\Example\\AppData\\Local\\Temp\\tako-uploads\\terminal\\305.jpg',
    'C:\\Users\\Example\\AppData\\Local\\Temp\\tako-uploads\\terminal\\304.jpg',
  ];
  const text = terminalAttachmentPaste(
    paths.map((path) => ({ path, mime: 'image/jpeg' })),
    false,
  );
  const frames = text
    .filter((chunk) => chunk.startsWith('\x1b[200~'))
    .map((chunk) => chunk.slice(6, -6));
  assert.deepEqual(frames, paths);
  assert.deepEqual(text, [`\x1b[200~${paths[0]}\x1b[201~`, `\x1b[200~${paths[1]}\x1b[201~`, ' ']);
  assert.ok(
    text.every((chunk) => !chunk.includes('\r') && !chunk.includes('\n')),
    'attaching must never submit the prompt',
  );
});
test('single image and spaced path retain attachment framing and an outside trailing space', () => {
  assert.deepEqual(
    terminalAttachmentPaste([{ path: 'C:\\My Photos\\one.png', mime: 'image/png' }], true),
    ['\x1b[200~"C:\\My Photos\\one.png"\x1b[201~', ' '],
  );
});
test('ordinary files keep the terminal paste mode and mixed uploads retain item boundaries', () => {
  assert.deepEqual(terminalAttachmentPaste([{ path: '/tmp/note.txt' }], false), [
    '/tmp/note.txt',
    ' ',
  ]);
  assert.deepEqual(
    terminalAttachmentPaste([{ path: '/tmp/one.png' }, { path: '/tmp/note.txt' }], true),
    ['\x1b[200~/tmp/one.png\x1b[201~', ' ', '\x1b[200~/tmp/note.txt\x1b[201~', ' '],
  );
  assert.deepEqual(terminalAttachmentPaste([], true), []);
  assert.throws(
    () => terminalAttachmentPaste([{ path: '/tmp/one\x1b[201~\r.png' }], true),
    /control/,
  );
});

test('Linux attachment paths quote shell metacharacters literally', () => {
  assert.deepEqual(terminalAttachmentPaste([{ path: "/tmp/a '$(touch x).txt" }], false), [
    "'/tmp/a '\\''$(touch x).txt'", ' ',
  ]);
});
