import type { TerminalInfo } from '../api/client';
import type { WorkspaceEditorTab } from '../components/editor/types';

export const workspaceWindowId = new URLSearchParams(location.search).get('window') || 'main';
export function windowSelectionKey(key: string): string { return workspaceWindowId === 'main' ? key : `${key}:window:${workspaceWindowId}`; }
const prefix = 'tako:window-transfer:';
const ownerPrefix = 'tako:tab-owner:';
const heartbeatKey = (id: string) => `tako:window-heartbeat:${id}`;
const ownerKey = (host: string, id: string) => `${ownerPrefix}${encodeURIComponent(host)}:${encodeURIComponent(id)}`;
export type WindowTabTransfer = { id: string; source: string; target: string; host: string; terminal?: TerminalInfo; editor?: WorkspaceEditorTab; accepted?: boolean };

export function ownsWorkspaceTab(host: string, id: string): boolean {
  try {
    const owner = localStorage.getItem(ownerKey(host,id));
    if (!owner) return workspaceWindowId === 'main';
    if (owner === workspaceWindowId) return true;
    return workspaceWindowId === 'main' && Date.now()-Number(localStorage.getItem(heartbeatKey(owner)))>120000;
  } catch { return true; }
}

export function claimWorkspaceTab(host: string, id: string): void { localStorage.setItem(ownerKey(host,id),workspaceWindowId); }

export function subscribeWorkspaceWindows(host: string, receive: (transfer: WindowTabTransfer) => void, changed: (tabId: string) => void): () => void {
  const heartbeat = () => localStorage.setItem(heartbeatKey(workspaceWindowId),String(Date.now()));
  heartbeat();
  const check = () => {
    heartbeat();
    for (let i=0;i<localStorage.length;i++) {
      const key=localStorage.key(i); if(!key?.startsWith(prefix))continue;
      try {
        const item=JSON.parse(localStorage.getItem(key)||'null') as WindowTabTransfer | null;
        if (!item || item.accepted || item.target !== workspaceWindowId || item.host !== host || item.source === workspaceWindowId) continue;
        const tabId=item.terminal?.id||item.editor?.id;
        if (!tabId || (!item.terminal?.cwd && !item.editor?.cwd)) continue;
        receive(item);
        claimWorkspaceTab(host,tabId);
        localStorage.setItem(key,JSON.stringify({...item,accepted:true}));
      } catch { /* A partial or stale transfer stays with its source window. */ }
    }
  };
  const change = (event: StorageEvent) => {
    if(event.key?.startsWith(prefix))check();
    if(event.key?.startsWith(`${ownerPrefix}${encodeURIComponent(host)}:`))changed(decodeURIComponent(event.key.slice(event.key.lastIndexOf(':')+1)));
  };
  const release = () => {
    const keys:string[]=[];
    for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key?.startsWith(ownerPrefix)&&localStorage.getItem(key)===workspaceWindowId)keys.push(key);}
    for(const key of keys)localStorage.removeItem(key);
    localStorage.removeItem(heartbeatKey(workspaceWindowId));
  };
  const timer=window.setInterval(check,1000);check();
  window.addEventListener('storage',change);window.addEventListener('beforeunload',release);window.addEventListener('pagehide',release);
  let polling=false;
  const nativeTimer=window.setInterval(()=>{
    if(!window.takoDesktop?.ListWorkspaceWindows||polling)return;
    polling=true;
    void window.takoDesktop.ListWorkspaceWindows().then((items)=>{
      const live=new Set(items.map((item)=>item.id));
      const keys:string[]=[];
      for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key?.startsWith(`${ownerPrefix}${encodeURIComponent(host)}:`)&&!live.has(localStorage.getItem(key)||''))keys.push(key);}
      for(const key of keys){localStorage.removeItem(key);changed(decodeURIComponent(key.slice(key.lastIndexOf(':')+1)));}
    }).catch(()=>{}).finally(()=>{polling=false;});
  },3000);
  return()=>{clearInterval(timer);clearInterval(nativeTimer);window.removeEventListener('storage',change);window.removeEventListener('beforeunload',release);window.removeEventListener('pagehide',release);};
}

export async function transferWorkspaceTab(tab: { terminal?: TerminalInfo; editor?: WorkspaceEditorTab }, host: string, target?: string): Promise<void> {
  if(tab.editor?.isDirty)throw new Error('Save this file before moving it to another window.');
  const id=crypto.randomUUID();const key=prefix+id;
  const item:WindowTabTransfer={...tab,id,source:workspaceWindowId,target:target||'',host};
  let popup:Window|null=null;
  localStorage.setItem(key,JSON.stringify(item));
  try {
    if(!target){
      if(window.takoDesktop?.NewWorkspaceWindow)item.target=await window.takoDesktop.NewWorkspaceWindow(id);
      else {
        item.target=crypto.randomUUID();
        const url=new URL(location.href);url.searchParams.set('window',item.target);url.searchParams.set('transfer',id);
        popup=window.open(url,'_blank');
        if(!popup)throw new Error('Allow popups to move this tab to a new window.');
      }
      localStorage.setItem(key,JSON.stringify(item));
    }
    await new Promise<void>((resolve,reject)=>{
      const started=Date.now();
      const timer=setInterval(()=>{
        let accepted=false;try{accepted=JSON.parse(localStorage.getItem(key)||'null')?.accepted===true;}catch{}
        if(accepted){clearInterval(timer);resolve();}
        else if(Date.now()-started>30000){clearInterval(timer);reject(new Error('The destination window did not accept the tab. The source tab has been kept.'));}
      },150);
    });
    if(popup){
      const destination=popup,tabId=tab.terminal?.id||tab.editor!.id;
      const watch=window.setInterval(()=>{
        if(!destination.closed)return;
        clearInterval(watch);
        const key=ownerKey(host,tabId);
        if(localStorage.getItem(key)===item.target){localStorage.removeItem(key);window.dispatchEvent(new StorageEvent('storage',{key,oldValue:item.target,newValue:null}));}
      },500);
    }
  }finally{localStorage.removeItem(key);}
}
