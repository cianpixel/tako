import React from 'react';
import { FileText, Globe, MessageSquare, Plus, Terminal, X } from 'lucide-react';
import type { TerminalInfo } from '../api/client';
import type { WorkspaceEditorTab } from './editor/types';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { InlineTitleInput } from './InlineTitleInput';
import { terminalWorkspaceTitle } from './TerminalPaneHeader';
import { QuickCommandsMenu } from './QuickCommandsMenu';
import { PowerShellIcon, CmdIcon, GitBashIcon, OpenAIIcon, AntigravityIcon } from './ProviderIcons';
import { resolveTerminalProvider } from '../utils/terminalProvider';
import { TerminalTabStatus } from './TerminalTabStatus';

export function PaneGroupStrip({ workspace, tabIds, activeId, focused, terminals, editors, shellLabels, accounts, onSelect, onClose, onNew, onContext, renamingId, onRename, onCommit, onCancel, onRun, onCloseGroup, projectId }: {
  workspace:string;tabIds:string[];activeId:string;focused:boolean;terminals:TerminalInfo[];editors:WorkspaceEditorTab[];projectId?:string;
  shellLabels:Map<string,string>;accounts:readonly {id:string;provider:string}[];
  onSelect:(id:string)=>void;onClose:(id:string)=>void;onNew:(button:HTMLElement)=>void;onContext:(id:string,event:React.MouseEvent)=>void;
  renamingId:string|null;onRename:(id:string)=>void;onCommit:(id:string,title:string)=>void;onCancel:()=>void;onRun:(command:string,label:string)=>void;
  onCloseGroup:()=>void;
}) {
  return <div className="pane-group-tabbar" data-focused={focused||undefined}>
    <WorkspaceTabStrip workspace={workspace} activeId={activeId} onActivate={onSelect} label="Pane tabs">
      {tabIds.map((id)=>{
        const term=terminals.find((item)=>item.id===id),editor=editors.find((item)=>item.id===id);
        if(!term&&!editor)return null;
        const title=term?(shellLabels.get(term.id) ?? terminalWorkspaceTitle(term.title,term.cwd)):editor!.title||editor!.filePath.split(/[\\/]/).pop()||'File';
        const provider=term?resolveTerminalProvider(term,accounts):null;
        const shell=term?`${term.shell} ${term.command}`.toLowerCase():'';
        const Icon=term?provider==='codex'?OpenAIIcon:provider==='antigravity'?AntigravityIcon:/powershell|pwsh/.test(shell)?PowerShellIcon:/cmd/.test(shell)?CmdIcon:/bash/.test(shell)?GitBashIcon:Terminal:editor?.mode==='chat'?MessageSquare:editor?.mode==='browser'?Globe:FileText;
        return <div key={id} role="tab" tabIndex={0} data-tab-id={id} data-workspace-tab={term?'terminal':'editor'} aria-selected={id===activeId} onClick={()=>onSelect(id)} onDoubleClick={()=>onRename(id)} onContextMenu={(e)=>{e.preventDefault();onContext(id,e);}} onAuxClick={(e)=>{if(e.button===1){e.preventDefault();onClose(id);}}} className={`workspace-tab group flex items-center gap-1 px-2 text-xs cursor-pointer ${id===activeId?'workspace-tab-active text-[#f0f0f0]':'text-[#acacac]'}`}>
          <span data-tab-drag-icon className="inline-flex items-center gap-1">{term && provider && <TerminalTabStatus terminal={term}/>}<Icon className="size-3 shrink-0"/></span>{renamingId===id?<InlineTitleInput value={term ? terminalWorkspaceTitle(term.title,term.cwd) : title} label="Change Title" onCommit={(value)=>onCommit(id,value)} onCancel={onCancel}/>:<span data-tab-drag-label className="min-w-0 flex-1 truncate">{title}</span>}<button type="button" aria-label={`Close tab ${title}`} onMouseDown={(e)=>{e.stopPropagation();e.preventDefault();}} onClick={(e)=>{e.stopPropagation();onClose(id);}} className={`shrink-0 rounded-sm hover:bg-white/10 ${id===activeId?'':'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}><X size={12}/></button>
        </div>;
      })}
      <button type="button" aria-label="New tab in pane" className="workspace-tab-add rail-icon-button shrink-0" onClick={(e)=>onNew(e.currentTarget)}><Plus size={14}/></button>
    </WorkspaceTabStrip>
    <QuickCommandsMenu paneActions activeProjectId={projectId} onRunCommand={onRun} onClosePane={onCloseGroup}/>
  </div>;
}
