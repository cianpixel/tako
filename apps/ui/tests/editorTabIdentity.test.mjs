import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../src/components/editor/types.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { makeEditorTabId, resolveEditorTabId } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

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
