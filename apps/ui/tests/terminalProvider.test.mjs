import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../../../packages/remote/src/terminalProvider.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
} });
const { resolveTerminalProvider } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const accounts = [{ id: 'c1', provider: 'codex' }, { id: 'a1', provider: 'antigravity' }];

for (const [name, terminal, expected] of [
  ['Codex task about Antigravity', { command: 'codex resume abc', title: 'Hiển thị loại tài khoản Antigravity', account_id: 'c1' }, 'codex'],
  ['Codex task about agy', { command: 'codex', title: 'Fix agy CLI', account_id: 'c1' }, 'codex'],
  ['Antigravity task about Codex', { command: 'agy --conversation abc', title: 'Fix Codex permissions', account_id: 'a1' }, 'antigravity'],
  ['provider in prompt argument is not executable', { command: 'codex -p "antigravity agy"', title: 'AGY' }, 'codex'],
  ['Codex in agy prompt', { command: 'agy -p "codex"', title: 'Codex' }, 'antigravity'],
  ['quoted Windows executable', { command: '& "C:\\Program Files\\Codex\\codex.exe" resume abc', title: 'Antigravity' }, 'codex'],
  ['Windows batch launcher', { command: 'call "C:\\tools\\agy.cmd"', title: 'Codex' }, 'antigravity'],
  ['POSIX executable', { command: '/usr/local/bin/codex resume abc', title: 'Antigravity' }, 'codex'],
  ['executable overrides a stale account', { command: 'agy', account_id: 'c1' }, 'antigravity'],
  ['account fallback when command missing', { title: 'Hiển thị Antigravity', account_id: 'c1' }, 'codex'],
  ['account fallback when command is wrapped', { command: 'wrapper.ps1', account_id: 'a1', title: 'Codex' }, 'antigravity'],
  ['shell echo is not an agent', { command: 'echo codex', title: 'Antigravity' }, null],
  ['unrelated executable path is not an agent', { command: 'C:\\codex\\python.exe script.py', title: 'Codex' }, null],
  ['arbitrary legacy task title is not evidence', { title: 'Discuss antigravity and codex' }, null],
  ['explicit legacy CLI label', { title: 'Codex' }, 'codex'],
  ['no selected terminal', undefined, null],
]) {
  test(name, () => assert.equal(resolveTerminalProvider(terminal, accounts), expected));
}
