import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import { transpile } from './helpers/transpile.mjs';
const compile=name=>transpile(readFileSync(new URL(`../src/utils/${name}.ts`,import.meta.url),'utf8'),{ format: 'esm' }).outputText;
const url=source=>`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const providerURL=url(transpile(readFileSync(new URL('../../../packages/remote/src/terminalProvider.ts',import.meta.url),'utf8'),{ format: 'esm' }).outputText);
const source=compile('terminalActivityIdentity').replace(/['"]\.\/terminalProvider['"]/,JSON.stringify(providerURL));
const {liveActivityTerminals,terminalActivitySession}=await import(url(source));
const {resolveTerminalProvider}=await import(providerURL);
const accounts=[{id:'codex-account',provider:'codex'},{id:'agy-account',provider:'antigravity'}];
const sessions=[{id:'session-a',provider:'codex',native_session_id:'native-a',owner_account:{id:'codex-account'}},
 {id:'session-b',provider:'codex',native_session_id:'native-b',owner_account:{id:'codex-account'}},
 {id:'agy',provider:'antigravity',native_session_id:'native-a'}];
const terminals=[{id:'term-a',command:'codex resume native-a',title:'Hiển thị loại tài khoản Antigravity',status:'running',activity_state:'working',account_id:'codex-account',resumed_session_id:'session-a'},
 {id:'term-b',command:'codex resume native-b',title:'Tắt tiếng Đức, thêm tiếng Trung',status:'running',activity_state:'working',account_id:'codex-account',resumed_session_id:'session-b',native_session_id:'native-a'}];
test('both agents remain visible regardless of activity sorting or a stale native session ID',()=>{
 for(const order of [terminals,[...terminals].reverse()]){
  const live=liveActivityTerminals(order,accounts);
  assert.equal(live.length,2);
  assert.equal(live.filter(t=>t.activity_state==='working').length,2);
  assert.deepEqual(live.map(t=>terminalActivitySession(t,sessions,accounts).id).sort(),['session-a','session-b']);
  assert.ok(live.every(t=>resolveTerminalProvider(t,accounts)==='codex'));
 }
});
test('two live PTYs sharing a resumed session are still two live agents',()=>{
 assert.equal(liveActivityTerminals([terminals[0],{...terminals[1],resumed_session_id:'session-a'}],accounts).length,2);
 assert.equal(liveActivityTerminals([terminals[0],terminals[0]],accounts).length,1);
});
test('titles and unrelated history cannot override CLI provider',()=>{
 const agy={...terminals[0],command:'agy',account_id:'agy-account',title:'Fix Codex'};
 assert.equal(resolveTerminalProvider(agy,accounts),'antigravity');
 assert.equal(terminalActivitySession(agy,sessions,accounts),undefined);
 assert.equal(terminalActivitySession({...terminals[0],resumed_session_id:undefined,native_session_id:'native-a'},sessions,accounts)?.provider,'codex');
});
test('same workspace does not attribute another agent preview to a fresh or missing session',()=>{
 assert.equal(terminalActivitySession({...terminals[0],resumed_session_id:undefined},sessions,accounts),undefined);
 assert.equal(terminalActivitySession({...terminals[1],resumed_session_id:'not-indexed'},sessions,accounts),undefined);
});
test('running shells with provider names in task text do not become agents',()=>{
 assert.deepEqual(liveActivityTerminals([{id:'shell',command:'pwsh',title:'antigravity codex',status:'running'}],accounts),[]);
 assert.deepEqual(liveActivityTerminals([{...terminals[0],status:'exited'}],accounts),[]);
});
