import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {transpile} from './helpers/transpile.mjs';
const context=vm.createContext({exports:{},URL});
vm.runInContext(transpile(readFileSync(new URL('../src/utils/browserURL.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText,context);
const {normalizedBrowserURL}=context.exports;
test('browser addresses accept local previews and reject executable or privileged pages',()=>{
  assert.equal(normalizedBrowserURL('localhost:3000/preview'),'http://localhost:3000/preview');
  assert.equal(normalizedBrowserURL('example.com'),'https://example.com/');
  for(const address of ['javascript:alert(1)','file:///C:/secret','data:text/html,test','https://user:pass@example.com','HTTP://LOCALHOST:5173/','http://127.0.0.1:47821/'])assert.throws(()=>normalizedBrowserURL(address));
});
