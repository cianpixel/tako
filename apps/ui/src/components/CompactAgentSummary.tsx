import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { AgentStateDot, type AgentDotState } from './WorkspaceTreePanel';
import { TakoTooltip } from './TakoTooltip';

export function CompactAgentSummary({ groups, subjectLabel, expanded, onToggle, children }: {
  groups: { state: AgentDotState; count: number; icons: { key: string; icon: React.ReactNode }[]; unread: boolean }[];
  subjectLabel: string;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const [hasRendered, setHasRendered] = useState(expanded);
  if (expanded && !hasRendered) setHasRendered(true);
  const summary = groups.map(group => `${group.count} ${group.state}`).join(', ');
  const unread = groups.filter(group => group.state === 'done' && group.unread).length > 0;
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return <>
    <button type="button" draggable={false} aria-expanded={expanded}
      aria-label={expanded ? `Collapse ${subjectLabel}` : `Expand ${subjectLabel}. ${summary}${unread ? '. Unread completion' : ''}`}
      className={`compact-agent-summary-button ms-0.5 flex h-6 w-[calc(100%-0.125rem)] min-w-0 items-center gap-1 rounded-sm px-1 text-left text-[11px] leading-none text-[#acacac] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#737373] hover:bg-[#f0f0f0]/[0.035] ${expanded ? '' : 'translate-y-0.5 border border-white/[0.049] bg-[#353535]/35'}`}
      onClick={event => {event.preventDefault(); event.stopPropagation(); onToggle();}}
      onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();}}
      onMouseDown={stop} onPointerDown={stop} onDragStart={stop}>
      {expanded ? <span className="min-w-0 flex-1 truncate px-1 font-medium">{subjectLabel}</span> : <>
        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden" aria-hidden="true">
          {groups.length === 0 && <span className="truncate px-1">{subjectLabel}</span>}
          {groups.slice(0,3).map(group => <span key={group.state} className="inline-flex min-w-0 shrink-0 items-center gap-0.5 rounded-sm bg-[#2a2a2a]/70 px-1 py-0.5">
            <TakoTooltip side="right" sideOffset={6} content={group.state}><span className="inline-flex"><AgentStateDot state={group.state} size="sm" unread={group.state === 'done' && unread}/></span></TakoTooltip>
            <span className="inline-flex shrink-0 items-center -space-x-0.5 pl-0.5">{group.icons.map(item => <span key={item.key} className="inline-flex size-4 items-center justify-center rounded-full border border-white/[0.049] bg-[#2a2a2a]">{item.icon}</span>)}</span>
            {group.count > group.icons.length && <span className="shrink-0 text-[10px] tabular-nums text-[#acacac]/70">+{group.count-group.icons.length}</span>}
          </span>)}
        </span>
        {groups.length > 3 && <span className="shrink-0 text-[10px] tabular-nums text-[#acacac]/70">+{groups.slice(3).reduce((count,group)=>count+group.count,0)}</span>}
      </>}
      <ChevronDown aria-hidden="true" className={`size-3 shrink-0 transition-transform duration-150 ${expanded ? '' : '-rotate-90'}`}/>
    </button>
    <div className={`compact-agent-expansion-grid ${expanded ? 'compact-agent-expansion-grid-expanded' : ''}`} aria-hidden={!expanded} inert={!expanded || undefined}>
      <div className="min-h-0 min-w-0 overflow-x-visible overflow-y-clip">{(expanded || hasRendered) && <div className="compact-agent-expansion-content flex flex-col gap-0.5 pt-0.5">{children}</div>}</div>
    </div>
  </>;
}
