import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const url = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const provider = url(transpile(readFileSync(new URL('../../../packages/remote/src/terminalProvider.ts', import.meta.url), 'utf8'), {format:'esm'}).outputText);
const header = url(`export const terminalWorkspaceTitle = (title,cwd) => /^(powershell|pwsh|cmd(?:\\.exe)?|bash|zsh|terminal|codex|antigravity)$/i.test(title) ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || title : title;`);
const source = transpile(readFileSync(new URL('../src/utils/shellTabLabels.ts', import.meta.url), 'utf8'), {format:'esm'}).outputText
  .replace(/['"]\.\.\/components\/TerminalPaneHeader['"]/, JSON.stringify(header))
  .replace(/['"]\.\/terminalProvider['"]/, JSON.stringify(provider));
const { shellTabLabels } = await import(url(source));

test('shell ordinals survive reordering and sibling close without renaming agent tabs', () => {
  const tab = (id, created_at) => ({id, created_at, title:'powershell', cwd:'C:/tako'});
  const a=tab('a','1'), b=tab('b','2'), c=tab('c','3'), agent={...tab('agent','4'), title:'codex',command:'codex'};
  const assigned=new Map();
  let labels=shellTabLabels([c,a,agent,b],[],assigned);
  assert.equal(labels.get('a'),undefined);
  assert.equal(labels.get('b'),'tako · 2');
  assert.equal(labels.get('c'),'tako · 3');
  assert.equal(labels.has('agent'),false);
  labels=shellTabLabels([c,b,agent],[],assigned);
  assert.equal(labels.get('b'),'tako · 2');
  assert.equal(labels.get('c'),'tako · 3');
  labels=shellTabLabels([c,agent],[],assigned);
  assert.equal(labels.has('c'),false);
  labels=shellTabLabels([c,tab('new','5')],[],assigned);
  assert.equal(labels.get('c'),'tako · 3');
  assert.equal(labels.has('new'),false);
});
