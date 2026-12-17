import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';
const code=transpile(readFileSync(new URL('../src/utils/workspaceAgentSummary.ts',import.meta.url),'utf8'),{format:'esm'}).outputText;
const {agentBadge,overflowAgentBadge,compareWorkspaceAgentRows}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
test('rolls up child and every overflow agent in attention priority order',()=>{
  assert.equal(agentBadge('working',[{state:'permission'}]),'permission');
  assert.equal(overflowAgentBadge([{state:'idle'},{state:'working'},{state:'failed'},{state:'permission'}]),'permission');
  assert.equal(overflowAgentBadge([{state:'done'},{state:'idle'}]),null);
});
test('keeps active and sleeping panes visible ahead of saved history',()=>{
  const rows=[{id:'old',startedAt:'2020'},{id:'live-b',startedAt:'2025',terminal:{}},{id:'saved',startedAt:'2024'},{id:'live-a',startedAt:'2023',terminal:{}},{id:'sleep',startedAt:'',sleepingId:'sleep'}];
  assert.deepEqual(rows.sort(compareWorkspaceAgentRows).map(row=>row.id),['live-a','live-b','sleep','saved','old']);
});
