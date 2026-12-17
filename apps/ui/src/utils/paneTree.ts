export type PaneTree = { type: 'leaf'; tabId: string; groupId?: string; tabs?: string[] } | { type: 'split'; id: string; direction: 'vertical' | 'horizontal'; ratio: number; first: PaneTree; second: PaneTree };
export type PaneRect = { x: number; y: number; width: number; height: number };
export type PaneDivider = PaneRect & { id: string; direction: 'vertical' | 'horizontal'; ratio: number };

export function paneLeaves(tree: PaneTree | null | undefined): Extract<PaneTree,{type:'leaf'}>[] {
  return !tree ? [] : tree.type === 'leaf' ? [tree] : [...paneLeaves(tree.first), ...paneLeaves(tree.second)];
}

/** Replace a saved terminal identity without changing split directions or ratios. */
export function replacePaneTabId(tree: PaneTree, from: string, to: string): PaneTree {
  if (tree.type === 'split') return { ...tree, first: replacePaneTabId(tree.first, from, to), second: replacePaneTabId(tree.second, from, to) };
  return { ...tree, tabId: tree.tabId === from ? to : tree.tabId, tabs: tree.tabs?.map(id => id === from ? to : id) };
}

/** Restore only available tabs; never discard a currently open tab outside the snapshot. */
export function restoreSleepingPaneTree(snapshot: unknown, from: string, to: string, openIds: readonly string[]): PaneTree | null {
  const parsed = parsePaneTree(snapshot);
  if (!parsed) return null;
  const replaced = replacePaneTabId(parsed, from, to);
  const known = new Set([...openIds, to]);
  const snapshotIds = new Set(paneLeaves(replaced).flatMap(leaf => [leaf.tabId, ...(leaf.tabs || [])]));
  if (openIds.some(id => !snapshotIds.has(id))) return null;
  const project = (node: PaneTree): PaneTree | null => {
    if (node.type === 'split') {
      const first = project(node.first), second = project(node.second);
      return first && second ? { ...node, first, second } : first || second;
    }
    const tabs = [...new Set([node.tabId, ...(node.tabs || [])])].filter(id => known.has(id));
    if (!tabs.length) return null;
    return { ...node, tabId: tabs.includes(to) ? to : tabs.includes(node.tabId) ? node.tabId : tabs[0], tabs };
  };
  return project(replaced);
}

export function parsePaneTree(value: unknown, depth = 0, seen = new Set<string>()): PaneTree | null {
  if (!value || typeof value !== 'object' || depth > 32) return null;
  const node=value as Partial<PaneTree>;
  if(node.type==='leaf'&&typeof node.tabId==='string'&&node.tabId&&!seen.has(node.tabId)) {
    seen.add(node.tabId);
    return {type:'leaf',tabId:node.tabId,groupId:typeof node.groupId==='string'?node.groupId:`pane:${node.tabId}`,tabs:Array.isArray(node.tabs)?[...new Set([node.tabId,...node.tabs.filter((id):id is string=>typeof id==='string')])]:[node.tabId]};
  }
  if(node.type!=='split'||typeof node.id!=='string'||!['vertical','horizontal'].includes(node.direction||'')||typeof node.ratio!=='number'||!Number.isFinite(node.ratio))return null;
  const first=parsePaneTree(node.first,depth+1,seen),second=parsePaneTree(node.second,depth+1,seen);
  return first&&second?{type:'split',id:node.id,direction:node.direction!,ratio:Math.max(.1,Math.min(.9,node.ratio)),first,second}:null;
}

function mapLeaf(tree: PaneTree, id: string, replace: (leaf: Extract<PaneTree,{type:'leaf'}>)=>PaneTree): PaneTree {
  if(tree.type==='leaf')return tree.tabId===id?replace(tree):tree;
  return {...tree,first:mapLeaf(tree.first,id,replace),second:mapLeaf(tree.second,id,replace)};
}
function prune(tree: PaneTree|null, keep: Set<string>): PaneTree|null {
  if(!tree)return null;
  if(tree.type==='leaf')return keep.has(tree.tabId)?tree:null;
  const first=prune(tree.first,keep),second=prune(tree.second,keep);
  return first&&second?{...tree,first,second}:first||second;
}

export function reconcilePaneTree(saved: PaneTree|null|undefined, ids: readonly string[], active: string|null, direction: 'vertical'|'horizontal'): PaneTree|null {
  const next=[...new Set(ids)].slice(0,32),keep=new Set(next);
  let tree=parsePaneTree(saved);
  const old=paneLeaves(tree).map((leaf)=>leaf.tabId);
  const removed=old.filter((id)=>!keep.has(id));
  const added=next.filter((id)=>!old.includes(id));
  while(tree&&removed.length&&added.length) {
    const from=removed.shift()!,to=added.shift()!;
    tree=mapLeaf(tree,from,(leaf)=>({...leaf,tabId:to,tabs:[...new Set([...(leaf.tabs||[from]),to])]}));
  }
  tree=prune(tree,keep);
  for(const id of next) {
    if(paneLeaves(tree).some((leaf)=>leaf.tabId===id))continue;
    if(!tree){tree={type:'leaf',tabId:id,tabs:[id]};continue;}
    const target=paneLeaves(tree).some((leaf)=>leaf.tabId===active)?active!:paneLeaves(tree).at(-1)!.tabId;
    const clean=(node:PaneTree):PaneTree=>node.type==='leaf'?{...node,tabs:node.tabs?.filter((tab)=>tab!==id)}:{...node,first:clean(node.first),second:clean(node.second)};
    tree=clean(tree);
    tree=mapLeaf(tree,target,(leaf)=>({type:'split',id:`split:${id}`,direction,ratio:.5,first:leaf,second:{type:'leaf',tabId:id,tabs:[id]}}));
  }
  return tree;
}

export function bindPaneTabs(tree: PaneTree|null, allIds: readonly string[]): PaneTree|null {
  if(!tree)return null;
  const known=new Set(allIds),assigned=new Set<string>();
  const bind=(node:PaneTree):PaneTree=>{
    if(node.type==='split')return {...node,first:bind(node.first),second:bind(node.second)};
    const tabs=[node.tabId,...(node.tabs||[])].filter((id)=>known.has(id)&&!assigned.has(id));
    for(const id of tabs)assigned.add(id);
    return {...node,tabs:[...new Set(tabs)]};
  };
  let result=bind(tree);
  const first=paneLeaves(result)[0];
  if(first)result=mapLeaf(result,first.tabId,(leaf)=>({...leaf,tabs:[...(leaf.tabs||[]),...allIds.filter((id)=>!assigned.has(id))]}));
  return result;
}

export function activatePaneTab(tree: PaneTree|null, tabId: string, fallback: string|null): PaneTree|null {
  if(!tree)return {type:'leaf',tabId,tabs:[tabId]};
  const owner=paneLeaves(tree).find((leaf)=>leaf.tabs?.includes(tabId))||paneLeaves(tree).find((leaf)=>leaf.tabId===fallback)||paneLeaves(tree)[0];
  return mapLeaf(tree,owner.tabId,(leaf)=>({...leaf,tabId,tabs:[...new Set([...(leaf.tabs||[]),tabId])]}));
}

export function resizePaneTree(tree: PaneTree, id: string, ratio: number): PaneTree {
  if(tree.type==='leaf')return tree;
  return tree.id===id?{...tree,ratio:Math.max(.1,Math.min(.9,ratio))}:{...tree,first:resizePaneTree(tree.first,id,ratio),second:resizePaneTree(tree.second,id,ratio)};
}

export function movePaneTab(tree: PaneTree, tabId: string, targetTabId: string): PaneTree {
  const source=paneLeaves(tree).find((leaf)=>leaf.tabs?.includes(tabId)||leaf.tabId===tabId),target=paneLeaves(tree).find((leaf)=>leaf.tabId===targetTabId);
  if(!source||!target||source===target)return tree;
  const move=(node:PaneTree):PaneTree|null=>{
    if(node.type==='split'){const first=move(node.first),second=move(node.second);return first&&second?{...node,first,second}:first||second;}
    if(node.tabId===source.tabId){const tabs=(node.tabs||[node.tabId]).filter((id)=>id!==tabId);return tabs.length?{...node,tabs,tabId:node.tabId===tabId?tabs[0]:node.tabId}:null;}
    if(node.tabId===targetTabId)return {...node,tabId,tabs:[...new Set([...(node.tabs||[node.tabId]),tabId])]};
    return node;
  };
  return move(tree)||tree;
}

export function splitPaneTab(tree: PaneTree, tabId: string, targetTabId: string, zone: 'left'|'right'|'up'|'down'): PaneTree {
  const source = paneLeaves(tree).find(leaf => leaf.tabId === tabId || leaf.tabs?.includes(tabId));
  const target = paneLeaves(tree).find(leaf => leaf.tabId === targetTabId);
  if (!source || !target || (source === target && (source.tabs || [source.tabId]).length <= 1)) return tree;
  if (paneLeaves(tree).length >= 32 && (source.tabs || [source.tabId]).length > 1) return tree;
  const remove = (node: PaneTree): PaneTree | null => {
    if (node.type === 'split') { const first = remove(node.first), second = remove(node.second); return first && second ? { ...node, first, second } : first || second; }
    if (node !== source) return node;
    const tabs = (node.tabs || [node.tabId]).filter(id => id !== tabId);
    return tabs.length ? { ...node, tabs, tabId: node.tabId === tabId ? tabs[0] : node.tabId } : null;
  };
  const cleaned = remove(tree);
  if (!cleaned) return tree;
  const newTarget = source === target && target.tabId === tabId ? (source.tabs || []).find(id => id !== tabId) : targetTabId;
  if (!newTarget || !paneLeaves(cleaned).some(leaf => leaf.tabId === newTarget)) return tree;
  return mapLeaf(cleaned, newTarget, leaf => {
    const added: PaneTree = { type:'leaf', tabId, groupId:`pane:${tabId}`, tabs:[tabId] };
    return { type:'split', id:`split:${tabId}:${targetTabId}`, direction: zone === 'left' || zone === 'right' ? 'vertical' : 'horizontal', ratio:.5, first: zone === 'left' || zone === 'up' ? added : leaf, second: zone === 'left' || zone === 'up' ? leaf : added };
  });
}

export function paneGeometry(tree: PaneTree|null): { rects: Record<string,PaneRect>; dividers: PaneDivider[] } {
  const rects:Record<string,PaneRect>={},dividers:PaneDivider[]=[];
  const visit=(node:PaneTree,box:PaneRect)=>{
    if(node.type==='leaf'){rects[node.tabId]=box;return;}
    dividers.push({...box,id:node.id,direction:node.direction,ratio:node.ratio});
    if(node.direction==='vertical'){
      visit(node.first,{...box,width:box.width*node.ratio});
      visit(node.second,{...box,x:box.x+box.width*node.ratio,width:box.width*(1-node.ratio)});
    }else{
      visit(node.first,{...box,height:box.height*node.ratio});
      visit(node.second,{...box,y:box.y+box.height*node.ratio,height:box.height*(1-node.ratio)});
    }
  };
  if(tree)visit(tree,{x:0,y:0,width:100,height:100});
  return {rects,dividers};
}
