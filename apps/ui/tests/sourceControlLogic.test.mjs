import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../src/components/inspector/sourceControlLogic.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
);
const logic = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const baseInputs = {
  staged: 0,
  changes: 0,
  conflicts: 0,
  hasMessage: false,
  busy: '',
  generating: false,
  ahead: 0,
  behind: 0,
  upstream: 'origin/main',
  hasRemote: true,
  detached: false,
  canCreatePr: false,
};

test('dedupeFileCount counts overlapping paths across sections once', () => {
  const count = logic.dedupeFileCount([
    { entries: [{ cwd: 'C:/repo', path: 'src/a.ts' }, { cwd: 'C:/repo', path: 'src/b.ts' }] },
    { entries: [{ cwd: 'C:/repo', path: 'src/a.ts' }] },
    { entries: [{ cwd: 'C:/repo', path: 'src/a.ts' }, { cwd: 'C:/repo', path: 'src/c.ts' }] },
  ]);
  assert.equal(count, 3);
});

test('primary action follows Orca priority ladder', () => {
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, staged: 2, conflicts: 1, hasMessage: true }),
    { kind: 'commit', disabled: true, reason: 'Resolve conflicts before committing' },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, staged: 1, hasMessage: false }),
    { kind: 'commit', disabled: true, reason: 'Enter a commit message to commit' },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, staged: 1, hasMessage: true }),
    { kind: 'commit', disabled: false },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, changes: 3 }),
    { kind: 'stage', disabled: false },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, upstream: '', hasRemote: true }),
    { kind: 'publish', disabled: false },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, ahead: 2, behind: 1 }),
    { kind: 'sync', disabled: false, ahead: 2, behind: 1 },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, ahead: 3 }),
    { kind: 'push', disabled: false, count: 3 },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, behind: 2 }),
    { kind: 'pull', disabled: false, count: 2 },
  );
  assert.deepEqual(
    logic.resolvePrimaryAction({ ...baseInputs, canCreatePr: true }),
    { kind: 'create_pr', disabled: false },
  );
});

test('composer textarea is locked when nothing is staged or conflicts exist', () => {
  assert.equal(logic.isComposerDisabled({ staged: 0, conflicts: 0, busy: '', generating: false }), true);
  assert.equal(logic.isComposerDisabled({ staged: 1, conflicts: 1, busy: '', generating: false }), true);
  assert.equal(logic.isComposerDisabled({ staged: 1, conflicts: 0, busy: 'commit', generating: false }), true);
  assert.equal(logic.isComposerDisabled({ staged: 1, conflicts: 0, busy: '', generating: false }), false);
});

test('commit dropdown omits primary action and keeps fetch/force_push escape hatches', () => {
  const pushInputs = { ...baseInputs, ahead: 2 };
  const primary = logic.resolvePrimaryAction(pushInputs);
  const items = logic.resolveCommitDropdownItems(pushInputs, primary);
  const kinds = items.map(i => i.kind);
  assert.equal(kinds.includes('push'), false);
  assert.equal(kinds.includes('pull'), false);
  assert.equal(kinds.includes('force_push'), true);
  assert.equal(kinds.includes('fetch'), true);

  const commitInputs = { ...baseInputs, staged: 1, hasMessage: true };
  const commitPrimary = logic.resolvePrimaryAction(commitInputs);
  const commitItems = logic.resolveCommitDropdownItems(commitInputs, commitPrimary);
  const commitKinds = commitItems.map(i => i.kind);
  assert.equal(commitKinds.includes('commit'), false);
  assert.equal(commitKinds.includes('commit_push'), true);
  assert.equal(commitKinds.includes('commit_sync'), true);
  assert.equal(commitKinds.includes('fetch'), true);
});

test('bulk actions hide while filter is active and path quoting handles spaces', () => {
  assert.equal(logic.shouldShowSectionBulkActions(''), true);
  assert.equal(logic.shouldShowSectionBulkActions('   '), true);
  assert.equal(logic.shouldShowSectionBulkActions('src/'), false);
  assert.equal(logic.formatRefLabel('refs/remotes/origin/main'), 'origin/main');
  assert.equal(logic.formatRefLabel('refs/heads/feat/sc'), 'feat/sc');
  assert.equal(logic.formatShellQuotedPath('C:/repo/src/app.ts'), 'C:/repo/src/app.ts');
  assert.equal(logic.formatShellQuotedPath('C:/my repo/a b.ts'), '"C:/my repo/a b.ts"');
});
