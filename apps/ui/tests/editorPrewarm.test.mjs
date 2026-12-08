import assert from 'node:assert/strict';import {test} from 'node:test';import {readFileSync} from 'node:fs';import vm from 'node:vm';import {transpile} from './helpers/transpile.mjs';
const exports={};vm.runInNewContext(transpile(readFileSync(new URL('../src/utils/editorPrewarm.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText,{exports,require:()=>({cachedModule:load=>load,scheduleIdlePrewarm:()=>()=>{}})});
test('editor intent recognizes code paths while excluding binary and default-preview formats',()=>{
 for(const path of ['src/app.tsx','C:\\repo\\main.GO','Dockerfile','.env.local','README.md','package.json'])assert.equal(exports.shouldWarmCodeEditor(path),true,path);
 for(const path of ['photo.png','photo.svg','data.csv','archive.zip','movie.mp4','file.pdf','unknown.blob','folder/'])assert.equal(exports.shouldWarmCodeEditor(path),false,path);
});
