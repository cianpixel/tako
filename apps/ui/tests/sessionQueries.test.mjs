import assert from 'node:assert/strict';
import {test} from 'node:test';import {readFileSync} from 'node:fs';import vm from 'node:vm';import {transpile} from './helpers/transpile.mjs';
const exports={};const calls=[];
vm.runInNewContext(transpile(readFileSync(new URL('../src/utils/sessionQueries.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText,{exports,require:()=>({api:{listSessions:params=>{calls.push(params);return {items:[]};}}})});
const key=value=>JSON.stringify(exports.sessionListOptions(value).queryKey);
test('equivalent session filters share keys across launchpad, sidebar and history',()=>{
 assert.equal(key(),key({project_id:undefined,q:'  ',account_id:''}));assert.equal(key(),JSON.stringify(['sessions','all']));
 assert.equal(key({project_id:'fixture'}),key({project_id:' fixture ',account_id:'',q:undefined}));
 assert.notEqual(key({project_id:'fixture'}),key());assert.notEqual(key({project_id:'fixture',q:'older'}),key({project_id:'fixture'}));assert.notEqual(key({account_id:'one'}),key({account_id:'two'}));
});
test('scoped queries still send filters to the server rather than filtering a limited global list',()=>{
 exports.sessionListOptions({project_id:'fixture',q:' older '}).queryFn();assert.equal(JSON.stringify(calls.at(-1)),JSON.stringify({project_id:'fixture',q:'older'}));
});
