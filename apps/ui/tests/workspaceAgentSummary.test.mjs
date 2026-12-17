import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';
const code=transpile(readFileSync(new URL('../src/utils/workspaceAgentSummary.ts',import.meta.url),'utf8'),{format:'esm'}).outputText;
const {agentBadge,overflowAgentBadge,compareWorkspaceAgentRows,groupWorkspaceAgents,isUnreadAgentActivity}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
test('unread completion requires activity evidence and follows the read or cleared mark',()=>{
  assert.equal(isUnreadAgentActivity('done',true),true);
  assert.equal(isUnreadAgentActivity('done',true,{read:true}),false);
  assert.equal(isUnreadAgentActivity('done',true,{cleared:true}),false);
  assert.equal(isUnreadAgentActivity('done',false),false);
  assert.equal(isUnreadAgentActivity('working',true),false);
});
test('groups agents by status and shows one icon per provider in frequency order',()=>{
  const rows=[{id:'1',state:'done',provider:'codex'},{id:'2',state:'failed',provider:'codex'},{id:'3',state:'done',provider:'agy'},{id:'4',state:'done',provider:'agy'},{id:'5',state:'idle',provider:'codex'}];
  const groups=groupWorkspaceAgents(rows);
  assert.deepEqual(groups.map(group=>group.state),['failed','done','idle']);
  assert.deepEqual(groups[1].icons.map(row=>row.id),['3','1']);
  assert.equal(groups[1].agents.length-groups[1].icons.length,1);
});
test('rolls up child and every overflow agent in attention priority order',()=>{
  assert.equal(agentBadge('working',[{state:'permission'}]),'permission');
  assert.equal(overflowAgentBadge([{state:'idle'},{state:'working'},{state:'failed'},{state:'permission'}]),'permission');
  assert.equal(overflowAgentBadge([{state:'done'},{state:'idle'}]),null);
});
test('keeps active and sleeping panes visible ahead of saved history',()=>{
  const rows=[{id:'old',startedAt:'2020'},{id:'live-b',startedAt:'2025',terminal:{}},{id:'saved',startedAt:'2024'},{id:'live-a',startedAt:'2023',terminal:{}},{id:'sleep',startedAt:'',sleepingId:'sleep'}];
  assert.deepEqual(rows.sort(compareWorkspaceAgentRows).map(row=>row.id),['live-a','live-b','sleep','saved','old']);
});
