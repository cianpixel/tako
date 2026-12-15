import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, ChevronDown, Plus } from 'lucide-react';
import { api } from '../api/client';

export function BotsSidebar({ scope, selected, onOpen, onCreate }: { scope: string; selected: string; onOpen: (id: string) => void; onCreate: () => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const bots = useQuery({ queryKey: ['desktop-bots', scope], queryFn: api.listBots, refetchInterval: 10000 });
  return <section className="shrink-0 border-b border-white/[0.07] pb-2" aria-label="Bots">
    <div className="mt-2 flex h-8 items-center justify-between gap-1 px-3">
      <button className="flex flex-1 items-center gap-1 text-left text-xs font-semibold text-[#acacac] hover:text-white" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>Bots <ChevronDown size={13} className={collapsed ? '-rotate-90' : ''} /></button>
      <button className="rounded-md p-1 text-[#aaa] hover:bg-white/10 hover:text-white" aria-label="New bot" onClick={onCreate}><Plus size={16} /></button>
    </div>
    {!collapsed && <div className="max-h-48 overflow-y-auto px-2">
      {bots.data?.items.map((bot) => <button key={bot.id} onClick={() => onOpen(bot.id)} className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-white/10 ${selected === bot.id ? 'bg-white/10 text-white' : 'text-[#ddd]'}`}><span className="grid size-5 shrink-0 place-items-center rounded-md bg-[#49687a]"><Bot size={13} /></span><span className="truncate">{bot.name}</span></button>)}
      {!bots.isLoading && !bots.error && !bots.data?.items.length && <div className="rounded-[10px] bg-white/[0.06] p-3"><p className="text-[13px] font-semibold">Your AI teammate</p><button onClick={onCreate} className="mt-2 flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-xs hover:bg-white/15"><Plus size={13} /> New bot</button></div>}
      {bots.error && <p role="alert" className="p-2 text-xs text-red-300">{bots.error.message}</p>}
    </div>}
  </section>;
}
