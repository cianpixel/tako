import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

const context=vm.createContext({exports:{}});
vm.runInContext(transpile(readFileSync(new URL('../src/utils/paneTree.ts',import.meta.url),'utf8'),{format:'cjs'}).outputText,context);
const {reconcilePaneTree,paneGeometry,resizePaneTree,paneLeaves,bindPaneTabs,activatePaneTab,parsePaneTree,movePaneTab,splitPaneTab,replacePaneTabId,restoreSleepingPaneTree}=context.exports;

test('dragging a tab to pane edges splits the target and keeps each tab exactly once',()=>{
  const original=bindPaneTabs(reconcilePaneTree(null,['a'],null,'vertical'),['a','b']);
  for (const [zone,x,y] of [['left',0,0],['right',50,0],['up',0,0],['down',0,50]]) {
    const result=splitPaneTab(original,'b','a',zone);
    assert.equal(paneLeaves(result).length,2);
    assert.equal(paneGeometry(result).rects.b.x,x);
    assert.equal(paneGeometry(result).rects.b.y,y);
    assert.equal(paneLeaves(result).flatMap(leaf=>leaf.tabs).sort().join(','),'a,b');
  }
  assert.equal(splitPaneTab(original,'a','missing','left'),original);
  const one=reconcilePaneTree(null,['a'],null,'vertical');
  assert.equal(splitPaneTab(one,'a','a','left'),one);
});

test('sequential sleeping-pane resumes restore saved split ratios without dropping new tabs',()=>{
  let saved=resizePaneTree(reconcilePaneTree(null,['old-a','old-b'],'old-a','vertical'),'split:old-b',.7);
  const first=restoreSleepingPaneTree(saved,'old-a','new-a',[]);
  assert.equal(first.tabId,'new-a');
  saved=replacePaneTabId(saved,'old-a','new-a');
  const second=restoreSleepingPaneTree(saved,'old-b','new-b',['new-a']);
  assert.equal(paneGeometry(second).rects['new-a'].width,70);
  assert.equal(paneGeometry(second).rects['new-b'].width,30.000000000000004);
  assert.equal(restoreSleepingPaneTree(saved,'old-b','new-b',['new-a','new-user-tab']),null);
});

test('resuming a sleeping tab beside a surviving peer preserves its pane group and other splits',()=>{
  let tree=bindPaneTabs(reconcilePaneTree(null,['left','right'],null,'vertical'),['left','right','peer']);
  tree=movePaneTab(tree,'peer','right');
  const peer=paneLeaves(tree).find(leaf=>leaf.tabs.includes('peer'));
  const restored=activatePaneTab(tree,'resumed',peer.tabId);
  const leaves=paneLeaves(restored);
  assert.equal(leaves.length,2);
  assert.ok(leaves.find(leaf=>leaf.tabId==='resumed').tabs.includes('peer'));
  assert.ok(leaves.some(leaf=>leaf.tabId==='left'));
});

test('nested splits retain independent directions and resize ratios after selection and closing a sibling',()=>{
  let tree=reconcilePaneTree(null,['a'],null,'vertical');
  tree=reconcilePaneTree(tree,['a','b'],'a','vertical');
  tree=reconcilePaneTree(tree,['a','b','c'],'b','horizontal');
  tree=resizePaneTree(tree,'split:c',.7);
  const {rects}=paneGeometry(tree);
  assert.equal(rects.a.width,50);
  assert.equal(rects.b.x,50);
  assert.equal(rects.b.height,70);
  assert.equal(rects.c.y,70);
  assert.ok(Math.abs(rects.c.height-30)<1e-9);
  tree=bindPaneTabs(tree,['a','b','c','d']);
  tree=activatePaneTab(tree,'d','b');
  assert.equal(paneLeaves(tree).map(leaf=>leaf.tabId).join(','),'d,b,c');
  assert.equal(paneGeometry(tree).rects.b.height,70);
  tree=reconcilePaneTree(tree,['d','c'],'b','horizontal');
  assert.equal(paneLeaves(tree).map(leaf=>leaf.tabId).join(','),'d,c');
  assert.equal(paneGeometry(tree).rects.c.width,50);
  assert.equal(paneGeometry(tree).rects.c.height,100);
});

test('moving active and inactive tabs preserves one owner and collapses only an empty group',()=>{
  let tree=bindPaneTabs(reconcilePaneTree(null,['a','b'],null,'vertical'),['a','b','c']);
  const targetGroup=paneLeaves(tree)[1].groupId;
  tree=movePaneTab(tree,'c','b');
  assert.equal(paneLeaves(tree).map(leaf=>leaf.tabId).join(','),'a,c');
  assert.equal(paneLeaves(tree)[1].groupId,targetGroup);
  assert.equal(paneLeaves(tree).flatMap(leaf=>leaf.tabs).filter(id=>id==='c').length,1);
  tree=movePaneTab(tree,'a','c');
  assert.equal(tree.type,'leaf');
  assert.equal(tree.tabId,'a');
  assert.equal([...tree.tabs].sort().join(','),'a,b,c');
});

test('corrupt persisted trees cannot duplicate a tab or restore non-finite geometry',()=>{
  const leaf={type:'leaf',tabId:'a'};
  assert.equal(parsePaneTree({type:'split',id:'bad',direction:'vertical',ratio:Infinity,first:leaf,second:{type:'leaf',tabId:'b'}}),null);
  assert.equal(parsePaneTree({type:'split',id:'bad',direction:'vertical',ratio:.5,first:leaf,second:leaf}),null);
  const rebuilt=reconcilePaneTree(null,['a','a','b'],null,'vertical');
  assert.equal(paneLeaves(rebuilt).map(leaf=>leaf.tabId).join(','),'a,b');
  assert.equal(resizePaneTree(rebuilt,'split:b',100).ratio,.9);
});
