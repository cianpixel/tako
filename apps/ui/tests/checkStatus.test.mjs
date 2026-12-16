import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {transpile} from './helpers/transpile.mjs';
const context=vm.createContext({exports:{}});
vm.runInContext(transpile(readFileSync(new URL('../src/utils/checkStatus.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText,context);
const {checkState,checksState}=context.exports;
test('completed neutral or cancelled checks never become running or failed',()=>{
  for(const conclusion of ['NEUTRAL','SKIPPED',''])assert.equal(checkState({status:'COMPLETED',conclusion}),'neutral');
  assert.equal(checkState({status:'COMPLETED',conclusion:'CANCELLED'}),'cancelled');
  assert.equal(checkState({status:'IN_PROGRESS',conclusion:''}),'pending');
  assert.equal(checkState({status:'QUEUED',conclusion:''}),'pending');
  assert.equal(checkState({status:'COMPLETED',conclusion:'TIMED_OUT'}),'failure');
  assert.equal(checkState({status:'COMPLETED',conclusion:'ACTION_REQUIRED'}),'failure');
  assert.equal(checksState([{status:'COMPLETED',conclusion:'SUCCESS'},{status:'IN_PROGRESS',conclusion:''}]),'pending');
  assert.equal(checksState([{status:'COMPLETED',conclusion:'FAILURE'},{status:'IN_PROGRESS',conclusion:''}]),'failure');
  assert.equal(checksState([]),undefined);
});
