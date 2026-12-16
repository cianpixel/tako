import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { WorkspaceEditorTab } from '../components/editor/types';
import { workspaceWindowId } from '../utils/workspaceWindows';

function read(host: string): WorkspaceEditorTab[] {
  try {
    const value=JSON.parse(localStorage.getItem(`tako_editor_tabs:${host}:${workspaceWindowId}`)||'[]');
    return Array.isArray(value)?value.filter((item)=>item&&typeof item.id==='string'&&item.id.startsWith('editor::')&&typeof item.cwd==='string'&&typeof item.filePath==='string'&&['edit','diff','combined-diff','git-graph','browser','chat'].includes(item.mode)).slice(0,200).map((item)=>({...item,isDirty:false})):[];
  }catch{return [];}
}

export function useWorkspaceEditorTabs(host: string): [WorkspaceEditorTab[], Dispatch<SetStateAction<WorkspaceEditorTab[]>>] {
  const [state,setState]=useState(()=>({host,tabs:read(host)}));
  const current=useRef(host);current.current=host;
  if(state.host!==host)setState({host,tabs:read(host)});
  const setTabs:Dispatch<SetStateAction<WorkspaceEditorTab[]>>=useCallback((action)=>{
    setState((previous)=>{
      const key=current.current;
      const initial=previous.host===key?previous.tabs:read(key);
      const tabs=typeof action==='function'?action(initial):action;
      try{localStorage.setItem(`tako_editor_tabs:${key}:${workspaceWindowId}`,JSON.stringify(tabs.map((tab)=>({...tab,isDirty:false}))));}catch{/* The live editor still works if storage is full. */}
      return {host:key,tabs};
    });
  },[]);
  return [state.host===host?state.tabs:[],setTabs];
}
