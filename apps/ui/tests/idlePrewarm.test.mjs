import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {test} from 'node:test';
import {transpile} from './helpers/transpile.mjs';
const source=transpile(readFileSync(new URL('../src/utils/idlePrewarm.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText;
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
function fixture({fallback=false}={}) {
 const callbacks=new Map();let id=0;
 const window={setTimeout:fn=>{callbacks.set(++id,fn);return id;},clearTimeout:key=>callbacks.delete(key)};
 if(!fallback){window.requestIdleCallback=fn=>{callbacks.set(++id,fn);return id;};window.cancelIdleCallback=key=>callbacks.delete(key);}
 const document=new EventTarget();document.hidden=false;const exports={};vm.runInNewContext(source,{exports,window,document,Promise});
 return {...exports,document,callbacks,turn(budget=20){assert.equal(callbacks.size,1);const [key,fn]=callbacks.entries().next().value;callbacks.delete(key);fn({timeRemaining:()=>budget});}};
}
test('idle warming yields between imports and waits for each import to finish',async()=>{
 const f=fixture(),calls=[];let finish;
 const stop=f.scheduleIdlePrewarm([()=>{calls.push(1);return new Promise(resolve=>finish=resolve);},async()=>calls.push(2)]);
 assert.deepEqual(calls,[]);f.turn(0);await flush();assert.deepEqual(calls,[]);
 f.turn();await flush();assert.deepEqual(calls,[1]);assert.equal(f.callbacks.size,0);
 finish();await flush();assert.equal(f.callbacks.size,1);f.turn();await flush();assert.deepEqual(calls,[1,2]);assert.equal(f.callbacks.size,0);stop();
});
test('hidden or disposed panels do not keep warming',async()=>{
 const f=fixture(),calls=[];let finish;
 const stop=f.scheduleIdlePrewarm([()=>new Promise(resolve=>finish=resolve),async()=>calls.push(2)]);
 f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'));assert.equal(f.callbacks.size,0);
 f.document.hidden=false;f.document.dispatchEvent(new Event('visibilitychange'));f.turn();await flush();stop();finish();await flush();assert.equal(f.callbacks.size,0);assert.deepEqual(calls,[]);
});
test('failed speculative imports can retry and share a later explicit load',async()=>{
 const f=fixture();let attempts=0;const load=f.cachedModule(async()=>{if(++attempts===1)throw Error('offline');return 'module';});
 f.scheduleIdlePrewarm([load]);f.turn();await flush();assert.equal(attempts,1);
 const first=load(),second=load();assert.equal(first,second);assert.equal(await second,'module');assert.equal(attempts,2);
});
test('browsers without idle callbacks yield using the timer fallback',async()=>{
 const f=fixture({fallback:true});let count=0;f.scheduleIdlePrewarm([async()=>count++]);assert.equal(count,0);f.turn();await flush();assert.equal(count,1);
});

test('different panels share a single speculative import slot',async()=>{
 const f=fixture(),calls=[];let firstDone;
 const stopA=f.scheduleIdlePrewarm([()=>{calls.push('a');return new Promise(resolve=>firstDone=resolve);}]);
 f.turn();await flush();
 const stopB=f.scheduleIdlePrewarm([async()=>calls.push('b')]);
 assert.equal(f.callbacks.size,0);assert.deepEqual(calls,['a']);
 firstDone();await flush();f.turn();await flush();assert.deepEqual(calls,['a','b']);stopA();stopB();
});
