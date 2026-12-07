import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';
const source=ts.transpileModule(readFileSync(new URL('../../../packages/remote/src/hubStore.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {hubApi,loadSavedQRCredentials}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
test('pair redemption checks the scanned PC identity before storing any credential',async()=>{
 const oldWindow=globalThis.window,oldStorage=globalThis.localStorage,store=new Map();
 let returnedKey='substituted';
 globalThis.localStorage={getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value)};
 globalThis.window={fetch:async()=>new Response(JSON.stringify({host:{id:'pc',name:'PC',public_key:returnedKey},device_id:'phone',resume_token:'test-pair-token'}))};
 try {
  await assert.rejects(hubApi.redeemQRInvite('https://hub.example','invite','Phone',{hostId:'pc',pubKey:'scanned-key'}),/identity does not match/);
  assert.equal(store.size,0);
  returnedKey='scanned-key';
  await hubApi.redeemQRInvite('https://hub.example','invite','Phone',{hostId:'pc',pubKey:'scanned-key'});
  assert.equal(loadSavedQRCredentials('https://hub.example')[0].publicKey,'scanned-key');
 }finally{globalThis.window=oldWindow;globalThis.localStorage=oldStorage;}
});

test('cancelled pairing never persists a late successful response',async()=>{
 const oldWindow=globalThis.window,oldStorage=globalThis.localStorage,store=new Map();
 let release;
 globalThis.localStorage={getItem:key=>store.get(key)||null,setItem:(key,value)=>store.set(key,value)};
 globalThis.window={fetch:()=>new Promise(resolve=>{release=()=>resolve(Response.json({host:{id:'pc',name:'PC',public_key:'scanned-key'},device_id:'phone',resume_token:'test-pair-token'}));})};
 try {
  const controller=new AbortController();
  const pairing=hubApi.redeemQRInvite('https://hub.example','invite','Phone',{hostId:'pc',pubKey:'scanned-key'},controller.signal);
  controller.abort();release();
  await assert.rejects(pairing,/abort/i);
  assert.equal(store.size,0,'late network completion cannot persist revoked pairing intent');
 }finally{globalThis.window=oldWindow;globalThis.localStorage=oldStorage;}
});
