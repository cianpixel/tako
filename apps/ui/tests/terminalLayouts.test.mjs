import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

function fixture() {
  const storage = new Map();
  const context = vm.createContext({ localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  const modules = new Map();
  const load = name => {
    if (modules.has(name)) return modules.get(name);
    const source = readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8');
    const { outputText } = transpile(source, { format: 'cjs' });
    const exports = {};
    context.exports = exports;
    context.require = path => load(path.replace('./', ''));
    vm.runInContext(outputText, context);
    modules.set(name, exports);
    return exports;
  };
  return { ...load('terminalLayouts'), storage };
}

const workspace = 'c:\\work\\tako';
const old = { id: 'old-tab', cwd: 'C:/work/tako' };
const newest = { id: 'new-tab', cwd: 'C:/work/tako' };
const selection = { [workspace]: { activeTabId: old.id, splitPaneIds: [old.id], splitDir: 'vertical' } };

test('reload restores the selected old terminal even when the server lists a newer terminal first', () => {
  const f = fixture();
  f.saveTerminalLayouts('pc-a', selection);
  const restored = f.restoreTerminalLayouts([newest, old], f.loadTerminalLayouts('pc-a'));
  assert.equal(restored[workspace].activeTabId, old.id);
  assert.equal(restored[workspace].splitPaneIds.join(), old.id);
});

test('another PC and the direct desktop keep independent selections for the same path', () => {
  const f = fixture();
  f.saveTerminalLayouts('pc-a', selection);
  f.saveTerminalLayouts('pc-b', { [workspace]: { ...selection[workspace], activeTabId: newest.id, splitPaneIds: [newest.id] } });
  f.saveTerminalLayouts(null, { [workspace]: { ...selection[workspace], activeTabId: 'desktop' } });
  assert.equal(f.loadTerminalLayouts('pc-a')[workspace].activeTabId, old.id);
  assert.equal(f.loadTerminalLayouts('pc-b')[workspace].activeTabId, newest.id);
  assert.equal(f.loadTerminalLayouts(null)[workspace].activeTabId, 'desktop');
});

test('each workspace restores its own terminal and normalizes Windows paths', () => {
  const f = fixture();
  const another = { id: 'other-tab', cwd: 'C:/work/other/' };
  const otherKey = 'c:\\work\\other';
  const saved = { ...selection, [otherKey]: { ...selection[workspace], activeTabId: another.id, splitPaneIds: [another.id] } };
  const restored = f.restoreTerminalLayouts([newest, another, { ...old, cwd: 'C:\\WORK\\TAKO\\' }], saved);
  assert.equal(restored[workspace].activeTabId, old.id);
  assert.equal(restored[otherKey].activeTabId, another.id);
});

test('a closed selected terminal falls back to a surviving split pane before a new terminal', () => {
  const f = fixture();
  const saved = { [workspace]: { activeTabId: 'closed-tab', splitPaneIds: ['closed-tab', old.id], splitDir: 'horizontal' } };
  const restored = f.restoreTerminalLayouts([newest, old], saved)[workspace];
  assert.equal(restored.activeTabId, old.id);
  assert.equal(restored.splitPaneIds.join(), old.id);
  assert.equal(restored.splitDir, 'horizontal');
});

test('a tab from another workspace cannot restore an invalid split or selection', () => {
  const f = fixture();
  const restored = f.restoreTerminalLayouts([newest, { ...old, cwd: 'C:/other' }], selection);
  assert.equal(restored[workspace].activeTabId, newest.id);
  assert.equal(restored[workspace].splitPaneIds.join(), newest.id);
});

test('new installs and vanished tabs use a valid running terminal without inventing IDs', () => {
  const f = fixture();
  assert.equal(f.restoreTerminalLayouts([newest], {})[workspace].activeTabId, newest.id);
  assert.equal(Object.keys(f.restoreTerminalLayouts([], selection)).length, 0);
});

test('corrupt local storage cannot prevent restoring terminals', () => {
  const f = fixture();
  f.storage.set('tako_terminal_layouts_v1:p2p:pc-a', 'invalid json');
  assert.equal(Object.keys(f.loadTerminalLayouts('pc-a')).length, 0);
  f.storage.set('tako_terminal_layouts_v1:p2p:pc-a', JSON.stringify({ [workspace]: { activeTabId: 123, splitPaneIds: ['old-tab', null, 'old-tab'], splitDir: 'invalid' } }));
  const restored = f.loadTerminalLayouts('pc-a')[workspace];
  assert.equal(restored.activeTabId, null);
  assert.equal(restored.splitPaneIds.join(), 'old-tab');
  assert.equal(restored.splitDir, 'vertical');
});

test('saved browser and chat tabs retain selection alongside restored terminals', () => {
  const f = fixture();
  const browser = {id:'editor::browser::saved',cwd:old.cwd};
  const chat = {id:'editor::chat::saved',cwd:old.cwd};
  const saved = {[workspace]:{activeTabId:browser.id,splitPaneIds:[old.id,browser.id],splitDir:'vertical'}};
  const restored = f.restoreTerminalLayouts([newest,old,browser,chat],saved)[workspace];
  assert.equal(restored.activeTabId,browser.id);
  assert.equal(restored.splitPaneIds.join(','),`${old.id},${browser.id}`);
});
