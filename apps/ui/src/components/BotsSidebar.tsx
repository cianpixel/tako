import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, ChevronDown, Plus } from 'lucide-react';
import { api } from '../api/client';
import mascotA from '../assets/bot-mascots/A1.webp';
import mascotE from '../assets/bot-mascots/E1.webp';
import mascotM from '../assets/bot-mascots/M1.webp';

export function BotsSidebar({ scope, selected, onOpen, onCreate, onCreateIntent }: { scope: string; selected: string; onOpen: (id: string) => void; onCreate: () => void; onCreateIntent?: () => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const [skipped, setSkipped] = useState(() => localStorage.getItem('tako_bots_intro_skipped') === '1');
  const bots = useQuery({ queryKey: ['desktop-bots', scope], queryFn: api.listBots, refetchInterval: 10000 });
  return <section className="shrink-0 border-b border-white/[0.07] pb-2" aria-label="Bots">
    <div className="group/sidebar-header mt-2 flex h-8 min-w-0 items-center justify-between gap-1.5 px-2">
      <button type="button" className="group/fold flex h-full min-w-0 flex-1 items-center gap-1 rounded-md text-left text-xs font-semibold text-[#acacac]/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/50" aria-label={collapsed ? 'Expand Bots' : 'Collapse Bots'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        <span className="min-w-0 truncate pl-2 pr-0.5">Bots</span>
        <span className={`flex size-5 shrink-0 items-center justify-center rounded-md transition-opacity duration-200 group-hover/fold:bg-white/10 group-hover/fold:text-white ${collapsed ? '' : '[@media(hover:hover)]:opacity-0 group-hover/sidebar-header:opacity-100 group-focus-visible/fold:opacity-100'}`}><ChevronDown size={12} className={collapsed ? '-rotate-90' : ''} /></span>
      </button>
      {!collapsed && <button type="button" className="flex size-6 shrink-0 items-center justify-center rounded-md text-[#f0f0f0] hover:bg-white/10" aria-label="New bot" onPointerEnter={onCreateIntent} onFocus={onCreateIntent} onClick={onCreate}><Plus size={12} /></button>}
    </div>
    {!collapsed && <div className="max-h-48 overflow-y-auto px-2">
      {bots.data?.items.map((bot) => <button key={bot.id} onClick={() => onOpen(bot.id)} className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-white/10 ${selected === bot.id ? 'bg-white/10 text-white' : 'text-[#ddd]'}`}><span className="grid size-5 shrink-0 place-items-center rounded-md bg-[#49687a]"><Bot size={13} /></span><span className="truncate">{bot.name}</span></button>)}
      {!bots.isLoading && !bots.error && !bots.data?.items.length && (skipped ? (
        <button onPointerEnter={onCreateIntent} onFocus={onCreateIntent} onClick={onCreate} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#acacac] hover:bg-white/10 hover:text-white"><Plus size={13} /> New bot</button>
      ) : (
        <div className="rounded-[10px] bg-[#242424] p-3 ring-1 ring-inset ring-white/10">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="flex shrink-0 -space-x-1" aria-hidden="true">{[mascotA, mascotE, mascotM].map((src) => <img key={src} src={src} alt="" className="size-5 rounded-[5px] bg-[#547083] object-cover ring-2 ring-[#242424]" />)}</span>
            <p className="min-w-0 text-[13px] font-semibold leading-tight">Your AI teammate</p>
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button onPointerEnter={onCreateIntent} onFocus={onCreateIntent} onClick={onCreate} className="flex items-center gap-1 rounded-md bg-[#ededed] px-2 py-1 text-xs font-medium text-[#171717] hover:bg-white"><Plus size={13} /> New bot</button>
            <button onClick={() => { localStorage.setItem('tako_bots_intro_skipped', '1'); setSkipped(true); }} className="rounded-md px-2 py-1 text-xs text-[#acacac] hover:bg-white/10 hover:text-white">Skip</button>
          </div>
        </div>
      ))}
      {bots.error && <p role="alert" className="p-2 text-xs text-red-300">{bots.error.message}</p>}
    </div>}
  </section>;
}
