import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/terminalGestures.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { attachTerminalTouchGestures } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

function fixture(t, { scale = 1, onVerticalPan, rows = 25 } = {}) {
  let now = 1000;
  let nextId = 0;
  const frames = new Map();
  const changes = [];
  const screen = new EventTarget();
  screen.offsetHeight = 400;
  screen.getBoundingClientRect = () => ({ height: 400 * scale });
  screen.addEventListener('-xterm-gesturechange', e => changes.push(e.translationY));
  const el = new EventTarget();
  const term = { rows, element: { querySelector: () => screen } };
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'requestAnimationFrame', cb => {
    frames.set(++nextId, cb);
    return nextId;
  });
  t.mock.method(globalThis, 'cancelAnimationFrame', id => frames.delete(id));
  const dispose = attachTerminalTouchGestures(el, {
    getTerminal: () => term, getFontSize: () => 14,
    onPinchStart() {}, onPinchPreview() {}, onPinchEnd() {}, onVerticalPan,
  });
  t.after(dispose);
  const touch = (type, y, elapsed = 16) => {
    now += elapsed;
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { touches: type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: 100, clientY: y }] });
    el.dispatchEvent(event);
    return event;
  };
  const frame = (elapsed = 16) => {
    now += elapsed;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(cb => cb(now));
  };
  return { touch, frame, changes, frames };
}

// The gesture code runs in a browser; keep only the globals needed by this harness.
globalThis.window = { scrollX: 0, scrollY: 0 };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

test('drag preserves finger direction and distance, including the initial threshold', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 103);
  f.touch('touchmove', 120);
  f.frame();
  assert.deepEqual(f.changes, [20]); // xterm subtracts translationY from scrollTop.
  f.touch('touchmove', 90);
  f.frame();
  assert.deepEqual(f.changes, [20, -30]);
});

test('release flushes pending drag once before continuous, decaying inertia', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 116);
  f.touch('touchend', 116, 0);
  assert.deepEqual(f.changes, [16]);
  f.frame();
  assert.ok(f.changes[1] > 14 && f.changes[1] < 16);
  f.frame();
  assert.ok(f.changes[2] > 0 && f.changes[2] < f.changes[1]);
});

test('holding still before release does not launch stale momentum', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 140);
  f.touch('touchend', 140, 120);
  assert.deepEqual(f.changes, [40]);
  assert.equal(f.frames.size, 0);
});

test('a new touch or cancellation stops momentum immediately', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 120);
  f.touch('touchend', 120);
  f.frame();
  const count = f.changes.length;
  f.touch('touchstart', 120);
  f.frame();
  assert.equal(f.changes.length, count);
  f.touch('touchmove', 150);
  f.touch('touchcancel', 150);
  f.frame();
  assert.equal(f.changes.length, count);
  assert.equal(f.frames.size, 0);
});

test('pan consumes both drag and momentum before terminal scrollback', t => {
  const pans = [];
  const f = fixture(t, { onVerticalPan: dy => { pans.push(dy); return dy; } });
  f.touch('touchstart', 100);
  f.touch('touchmove', 120);
  f.touch('touchend', 120);
  f.frame();
  assert.equal(pans.length, 2);
  assert.ok(pans[1] > 0);
  assert.deepEqual(f.changes, []);
});

test('scaled desktop view keeps content attached to finger in screen pixels', t => {
  const f = fixture(t, { scale: 0.5 });
  f.touch('touchstart', 100);
  f.touch('touchmove', 120);
  f.frame();
  assert.deepEqual(f.changes, [40]);
});

test('touch sequence cannot reach a second document-level gesture recognizer', t => {
  const f = fixture(t);
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    assert.equal(f.touch(type, type === 'touchmove' ? 120 : 100).cancelBubble, true);
  }
});

test('momentum distance is independent of display refresh rate', t => {
  const distance = interval => {
    const f = fixture(t);
    f.touch('touchstart', 100);
    f.touch('touchmove', 116);
    f.touch('touchend', 116, 0);
    for (let elapsed = 0; elapsed < 480; elapsed += interval) f.frame(interval);
    return f.changes.reduce((sum, dy) => sum + dy, 0);
  };
  assert.ok(Math.abs(distance(16) - distance(8)) < 0.001);
});

test('flick glides substantially farther without isolated row jumps at the end', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 116);
  f.touch('touchend', 116, 0);
  let position = 0;
  let row = 0;
  let lastRowFrame = 0;
  let largestGap = 0;
  let frameCount = 0;
  while (f.frames.size && frameCount < 300) {
    f.frame();
    frameCount++;
    position += f.changes.at(-1);
    const nextRow = Math.round(position / 16);
    if (nextRow !== row) {
      largestGap = Math.max(largestGap, (frameCount - lastRowFrame) * 16);
      lastRowFrame = frameCount;
      row = nextRow;
    }
  }
  const glide = f.changes.slice(1).reduce((sum, dy) => sum + dy, 0);
  assert.ok(glide > 400 && glide < 460, `glide: ${glide}px`);
  assert.ok(largestGap <= 96, `row update gap: ${largestGap}ms`);
  assert.equal(f.frames.size, 0);
});

test('inertia ends at the same position at 60 and 120 Hz', t => {
  const distance = interval => {
    const f = fixture(t);
    f.touch('touchstart', 100);
    f.touch('touchmove', 116);
    f.touch('touchend', 116, 0);
    for (let i = 0; f.frames.size && i < 400; i++) f.frame(interval);
    assert.equal(f.frames.size, 0);
    return f.changes.reduce((sum, dy) => sum + dy, 0);
  };
  assert.ok(Math.abs(distance(16) - distance(8)) < 0.001);
});

test('larger text ends inertia earlier to avoid slow individual line steps', t => {
  const f = fixture(t, { rows: 10 });
  f.touch('touchstart', 100);
  f.touch('touchmove', 116);
  f.touch('touchend', 116, 0);
  for (let i = 0; f.frames.size && i < 300; i++) f.frame();
  assert.ok(f.changes.slice(1, -1).every(dy => dy >= 8));
  assert.equal(f.frames.size, 0);
});

test('inertia does not resume after a long frame suspension', t => {
  const f = fixture(t);
  f.touch('touchstart', 100);
  f.touch('touchmove', 116);
  f.touch('touchend', 116, 0);
  f.frame(500);
  assert.deepEqual(f.changes, [16]);
  assert.equal(f.frames.size, 0);
});
