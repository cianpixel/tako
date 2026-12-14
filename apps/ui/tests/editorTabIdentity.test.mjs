import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const { outputText } = transpile(readFileSync(new URL('../src/components/editor/types.ts', import.meta.url), 'utf8'), { format: 'esm' });
const { makeEditorTabId, resolveEditorTabId } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('Linux workspaces differing only by case have distinct editor tabs', () => {
  assert.notEqual(makeEditorTabId('/home/me/Repo', 'edit', 'main.go'), makeEditorTabId('/home/me/repo', 'edit', 'main.go'));
  assert.equal(makeEditorTabId('C:/Work/Repo', 'edit', 'main.go'), makeEditorTabId('c:/work/repo', 'edit', 'main.go'));
});

test('historical snapshots and branch comparisons have independent tab identities', () => {
  const cwd = 'C:/workspace';
  const hash = 'abc1234';
  for (const mode of ['diff', 'combined-diff']) {
    const filePath = mode === 'diff' ? 'src/main.ts' : '';
    const snapshot = makeEditorTabId(cwd, mode, filePath, 'committed', `commit:${hash}`);
    const comparison = makeEditorTabId(cwd, mode, filePath, 'committed', `base:${hash}`);
    assert.notEqual(snapshot, comparison);
    const tabs = [
      { id: snapshot, cwd, mode, filePath, diffSource: 'committed', commit: hash },
      { id: comparison, cwd, mode, filePath, diffSource: 'committed', baseRef: hash },
    ];
    assert.equal(resolveEditorTabId(tabs, cwd, mode, filePath, 'committed', `commit:${hash}`), snapshot);
    assert.equal(resolveEditorTabId(tabs, cwd, mode, filePath, 'committed', `base:${hash}`), comparison);
    assert.notEqual(resolveEditorTabId(tabs, cwd, mode, filePath, 'committed', 'commit:def5678'), snapshot);
  }
});

test('renaming preserves tab identity without colliding with a recreated original path', () => {
  for (const mode of ['edit', 'diff']) {
    const cwd = 'C:/workspace';
    const diffSource = mode === 'diff' ? 'unstaged' : undefined;
    const originalId = makeEditorTabId(cwd, mode, 'original.txt', diffSource);
    const tabs = [{ id: originalId, cwd, mode, filePath: 'renamed.txt', diffSource, isDirty: true }];
    assert.equal(resolveEditorTabId(tabs, cwd, mode, 'renamed.txt', diffSource), originalId);
    const recreatedId = resolveEditorTabId(tabs, cwd, mode, 'original.txt', diffSource);
    assert.notEqual(recreatedId, originalId);
    tabs.push({ id: recreatedId, cwd, mode, filePath: 'original.txt', diffSource });
    assert.equal(resolveEditorTabId(tabs, cwd, mode, 'original.txt', diffSource), recreatedId);
    assert.equal(resolveEditorTabId(tabs, cwd, mode, 'renamed.txt', diffSource), originalId);
    assert.equal(tabs[0].isDirty, true);
  }
});
