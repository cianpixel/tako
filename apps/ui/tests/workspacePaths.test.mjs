import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const { outputText } = transpile(readFileSync(new URL('../src/utils/workspaceNames.ts', import.meta.url), 'utf8'));
const { normalizePathKey, pathsMatch } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('workspace identities preserve Linux/WSL case while matching Windows and WSL host aliases', () => {
  assert.equal(pathsMatch('C:\\Work\\Repo', 'c:/work/repo/'), true);
  assert.equal(pathsMatch('\\\\wsl$\\Ubuntu\\home\\Dev\\Repo', '//wsl.localhost/Ubuntu/home/Dev/Repo/'), true);
  assert.notEqual(normalizePathKey('//wsl.localhost/Ubuntu/home/Dev/Repo'), normalizePathKey('//wsl.localhost/Ubuntu/home/Dev/repo'));
  assert.equal(pathsMatch('/home/Dev/Repo', '/home/Dev/repo'), false);
});
