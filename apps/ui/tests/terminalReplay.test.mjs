import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/terminalGestures.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { createRafWriter } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

function fixture(t) {
  const frames = new Map(), timers = new Map(), writes = [], parsed = [];
  let nextId = 0;
  const oldWindow = globalThis.window;
  const oldRequestFrame = globalThis.requestAnimationFrame;
  const oldCancelFrame = globalThis.cancelAnimationFrame;
  globalThis.window = { setTimeout: fn => { timers.set(++nextId, fn); return nextId; } };
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  globalThis.requestAnimationFrame = fn => { frames.set(++nextId, fn); return nextId; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldRequestFrame === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = oldRequestFrame;
    if (oldCancelFrame === undefined) delete globalThis.cancelAnimationFrame; else globalThis.cancelAnimationFrame = oldCancelFrame;
  });
  const term = {
    cols: 120,
    write(bytes, callback) { writes.push(() => { if (bytes.length) parsed.push({ cols: term.cols, text: new TextDecoder().decode(bytes) }); callback?.(); }); },
  };
  const writer = createRafWriter(term);
  t.after(() => writer.dispose());
  const drainParser = () => { while (writes.length) writes.shift()(); };
  return { writer, term, frames, parsed, drainParser };
}

for (const replay of [
  '\x1b[1;80HTrust this folder?\r\n\x1b[7m1. Trust and continue\x1b[0m',
  '\x1b[?2026h\x1b[3J\x1b[1;80H1. Trust and continue\x1b[?2026l',
]) {
  test(`replay is parsed at the host grid before switching to phone fit (${replay.includes('3J') ? 'held repaint' : 'RAF batch'})`, t => {
    const f = fixture(t);
    f.writer.write(new TextEncoder().encode(replay));
    f.writer.afterPendingWrites(() => { f.term.cols = 42; });
    assert.equal(f.term.cols, 120, 'replay_end must not resize ahead of the async parser');
    assert.equal(f.frames.size, 0, 'replay bytes must not remain waiting for RAF');
    f.drainParser();
    assert.equal(f.parsed[0].cols, 120);
    assert.equal(f.parsed[0].text, replay);
    assert.equal(f.term.cols, 42);
    f.writer.write(new TextEncoder().encode('phone repaint'));
    f.writer.afterPendingWrites(() => {});
    f.drainParser();
    assert.equal(f.parsed[1].cols, 42);
  });
}

test('empty replay still waits behind writes already handed to xterm', t => {
  const f = fixture(t);
  f.term.write(new TextEncoder().encode('already queued desktop output'));
  let completed = false;
  f.writer.afterPendingWrites(() => { completed = true; });
  assert.equal(completed, false);
  f.drainParser();
  assert.equal(f.parsed[0].cols, 120);
  assert.equal(completed, true);
});
