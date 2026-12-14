import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

const exports = {};
const source = transpile(readFileSync(new URL('../src/utils/settings.ts', import.meta.url), 'utf8'), { format: 'cjs' }).outputText;
vm.runInNewContext(source, { exports, require: () => ({ patchSyncedPref() {} }) });

test('Linux agent prompts are literal shell arguments', { skip: process.platform === 'win32' }, () => {
  const prompt = `Don't expand $(printf injected) or $HOME and "quotes"`;
  const command = exports.buildAgentLaunchCommand('codex', { prompt, platform: 'linux' });
  const result = spawnSync('/bin/sh', ['-c', `set -- ${command}; printf '%s' "$2"`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, prompt);
});
