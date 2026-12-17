import {MenuItem} from './overlays/RadixOverlays';
import React, { useEffect, useState } from 'react';
import { AppWindow, ArrowUpRight } from 'lucide-react';
import { workspaceWindowId } from '../utils/workspaceWindows';

export function MoveTabMenuItems({ onMove }: { onMove: (windowId?: string) => void }) {
  const [windows,setWindows]=useState<{id:string;title:string}[]>([]);
  useEffect(()=>{
    let cancelled=false;
    if(window.takoDesktop?.ListWorkspaceWindows)void window.takoDesktop.ListWorkspaceWindows().then((items)=>{if(!cancelled)setWindows(items);}).catch(()=>{});
    else {
      const items=[];
      for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key?.startsWith('tako:window-heartbeat:')&&Date.now()-Number(localStorage.getItem(key))<120000){const id=key.slice('tako:window-heartbeat:'.length);items.push({id,title:id==='main'?'Tako':`Workspace ${id.slice(0,8)}`});}}
      setWindows(items);
    }
    return()=>{cancelled=true;};
  },[]);
  return <>
    <MenuItem asChild><button type="button" role="menuitem" className="tab-transfer-item" onClick={()=>onMove()}><AppWindow size={14}/>Move to New Window</button></MenuItem>
    {windows.filter((item)=>item.id!==workspaceWindowId).map((item)=><MenuItem asChild key={item.id}><button type="button" role="menuitem" className="tab-transfer-item" onClick={()=>onMove(item.id)}><ArrowUpRight size={14}/><span className="truncate">Move to {item.title}</span></button></MenuItem>)}
  </>;
}
