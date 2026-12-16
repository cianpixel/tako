import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, MessageSquare, Square, Terminal } from 'lucide-react';
import { api, type Account, type Project, type TakoBot } from '../api/client';
import { AgentRunOutput } from './AgentRunOutput';

export function NativeChatPane({ scope, cwd, projectId, accounts, projects, botId, initialPrompt, onBotCreated, onOpenTerminal, active = true }: {
  scope: string; cwd: string; projectId?: string; accounts: Account[]; projects: Project[]; botId?: string; initialPrompt?: string;
  onBotCreated: (id: string) => void; onOpenTerminal: (id: string) => void;
  active?: boolean;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(botId || '');
  const [draft, setDraft] = useState(initialPrompt || '');
  const [provider, setProvider] = useState('codex');
  const [accountId, setAccountId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const bots = useQuery({ queryKey: ['desktop-bots', scope], queryFn: api.listBots, enabled: active });
  const runs = useQuery({ queryKey: ['agent-runs', scope], queryFn: api.listBotRuns, enabled: active, refetchInterval: active ? 2000 : false });
  const bot = bots.data?.items.find((item) => item.id === selected);
  const messages = (runs.data?.items || []).filter((run) => run.bot_id === selected).sort((a,b) => a.created_at-b.created_at);
  const running = messages.find((run) => ['queued', 'starting', 'running'].includes(run.status));
  const conversations = (bots.data?.items || []).filter((item) => item.group === 'Chats' && item.cwd === cwd);
  useEffect(() => { setSelected(botId || ''); }, [botId]);
  useEffect(() => {
    if (!follow.current || !scroll.current) return;
    scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages.map((run) => `${run.id}:${run.status}`).join('|')]);
  useEffect(() => {
    const element=scroll.current;if(!element)return;
    const observer=new ResizeObserver(()=>{if(follow.current)element.scrollTop=element.scrollHeight;});
    for(const child of element.children)observer.observe(child);
    return()=>observer.disconnect();
  },[messages.length]);
  const send = async () => {
    if (!draft.trim() || busy || running) return;
    const text = draft.trim(); setBusy(true); setError('');
    try {
      let id = selected;
      if (!id) {
        const saved = await api.saveBot({ id: '', name: text.slice(0, 70), provider, account_id: accountId, project_id: projectId || '', cwd, instructions: '', group: 'Chats' });
        id = saved.id; setSelected(id); onBotCreated(id);
        qc.setQueryData<{ items: TakoBot[] }>(['desktop-bots', scope], (prev) => ({ items: [...(prev?.items || []), saved] }));
      }
      await api.sendBotMessage(id, text);
      setDraft(''); follow.current = true;
      await qc.invalidateQueries({ queryKey: ['agent-runs', scope] });
      input.current?.focus();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <section className="native-chat-pane" aria-label="Agent chat">
    <header className="native-chat-header"><MessageSquare size={15} /><span className="min-w-0 truncate">{bot?.name || 'New chat'}</span><span className="flex-1" />{conversations.length > 0 && <select aria-label="Chat history" className="rail-select max-w-48" value={selected} onChange={(e) => { setSelected(e.target.value); onBotCreated(e.target.value); }}><option value="">New chat</option>{conversations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}</header>
    <div ref={scroll} className="native-chat-scroll" onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight-el.scrollTop-el.clientHeight < 80; }}>
      {!messages.length && <div className="native-chat-welcome"><MessageSquare size={28} /><h2>What would you like to work on?</h2><p>{projects.find((p) => p.id === projectId)?.name || cwd}</p></div>}
      {runs.isError && <p role="alert" className="rail-error">{runs.error.message}</p>}
      {messages.map((run) => <article key={run.id} className="native-chat-turn"><div className="native-chat-user">{run.prompt}</div><div className="native-chat-answer">{run.terminal_id || ['completed','failed'].includes(run.status) ? <AgentRunOutput id={run.id} scope={scope} running={['running','starting'].includes(run.status)} /> : <p role="status" className="text-xs text-[#acacac]">{run.status === 'queued' ? 'Queued…' : run.status}</p>}{run.error && <p role="alert" className="rail-error">{run.error}</p>}<div className="mt-2 flex items-center gap-2 text-[11px] text-[#737373]"><span>{run.status}</span>{run.terminal_id && <button className="inline-flex items-center gap-1 hover:text-white" onClick={() => onOpenTerminal(run.terminal_id!)}><Terminal size={12} />Open terminal</button>}</div></div></article>)}
    </div>
    <form className="native-chat-composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {error && <p role="alert" className="rail-error">{error}</p>}
      <textarea ref={input} rows={3} aria-label="Message agent" placeholder="Ask your agent…" maxLength={32000} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <footer>{bot ? <span className="min-w-0 truncate text-xs text-[#acacac]">{bot.provider} · {accounts.find((a) => a.id === bot.account_id)?.display_name || 'Default account'}</span> : <><select className="rail-select" aria-label="Chat provider" value={provider} disabled={busy} onChange={(e) => { setProvider(e.target.value); setAccountId(''); }}><option value="codex">Codex</option><option value="antigravity">Antigravity</option></select><select className="rail-select max-w-48" aria-label="Chat account" value={accountId} disabled={busy} onChange={(e) => setAccountId(e.target.value)}><option value="">Default account</option>{accounts.filter((a) => a.provider === provider).map((a) => <option key={a.id} value={a.id}>{a.display_name}</option>)}</select></>}<span className="flex-1" />{running ? <button type="button" className="rail-icon-button" aria-label="Stop agent" disabled={busy} onClick={async () => { setBusy(true); setError(''); try { await api.stopBotRun(running.id); await qc.invalidateQueries({ queryKey: ['agent-runs', scope] }); } catch(e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }}><Square size={15} /></button> : <button type="submit" className="chat-send" aria-label="Send message" disabled={busy || !draft.trim()}><ArrowUp size={17} /></button>}</footer>
    </form>
  </section>;
}
