import { RetainedOverlay } from './overlays/RadixOverlays';
import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ChevronLeft, Send } from 'lucide-react';
import { api, type Account, type Project, type TakoBot } from '../api/client';
import { showConfirm } from './AppDialog';
import { TakoSelect } from './TakoSelect';
import { WorkspaceDialog } from './WorkspaceDialog';

const blankBot = (): TakoBot => ({ id: '', name: '', provider: 'codex', account_id: '', project_id: '', cwd: '', instructions: '', group: '' });
const input = 'w-full rounded-lg border border-white/10 bg-[#171717] px-3 py-2 text-sm text-white outline-none focus:border-blue-500';
const button = 'rounded-lg px-3 py-2 text-sm text-[#ededed] hover:bg-white/10 disabled:opacity-40';

function responseText(output: string) {
  const lines = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n');
  const messages: string[] = [];
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (item.item?.type === 'agent_message') messages.push(item.item.text);
      else if (item.response) messages.push(String(item.response));
    } catch { /* Terminal output can also be plain text. */ }
  }
  return messages.length ? messages.join('\n\n') : lines.join('\n');
}

function CompletedResponse({ id, scope }: { id: string; scope: string }) {
  const output = useQuery({ queryKey: ['desktop-bot-output', scope, id], queryFn: () => api.botRunOutput(id), retry: false, staleTime: Infinity });
  if (output.isLoading) return <p className="text-xs text-[#999]">Loading response…</p>;
  if (output.error) return <p className="text-xs text-[#999]">Response unavailable: {output.error.message}</p>;
  return output.data?.output ? <pre className="whitespace-pre-wrap break-words font-sans text-[#ddd]">{responseText(output.data.output)}</pre> : null;
}

export function BotsPanel({ accounts, projects, onClose, onEditorClose, modalOnly = false, scope = 'local', selectedBot, createRequest, onSelected }: { accounts: Account[]; projects: Project[]; onClose: () => void; onEditorClose: () => void; modalOnly?: boolean; scope?: string; selectedBot: string; createRequest: number; onSelected: (id: string) => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(selectedBot);
  useEffect(() => { setSelected(selectedBot); setEditor(null); setError(''); }, [selectedBot]);
  useEffect(() => { if (createRequest) { setEditor(blankBot()); setError(''); } }, [createRequest]);
  const [editor, setEditor] = useState<TakoBot | null>(null);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const closeEditor = () => { setEditor(null); onEditorClose(); if (modalOnly || !selected) onClose(); };
  const [outputs, setOutputs] = useState<Record<string, string>>({});
  const bots = useQuery({ queryKey: ['desktop-bots', scope], queryFn: api.listBots, refetchInterval: 10000 });
  const runs = useQuery({ queryKey: ['desktop-bot-runs', scope], queryFn: api.listBotRuns, refetchInterval: selected ? 3000 : 10000 });
  const bot = bots.data?.items.find((item) => item.id === selected);
  const botRuns = (runs.data?.items ?? []).filter((run) => run.bot_id === selected).sort((a, b) => a.created_at - b.created_at);
  const refresh = async () => { await Promise.all([qc.invalidateQueries({ queryKey: ['desktop-bots', scope] }), qc.invalidateQueries({ queryKey: ['desktop-bot-runs', scope] })]); };
  const action = async (fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError('');
    try { await fn(); await refresh(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); return false; }
    finally { setBusy(false); }
  };
  return (
    <div className={modalOnly ? 'contents' : 'flex h-full min-h-0 flex-col bg-[#0a0a0a]'} aria-label="Bot workspace">
      <div className={modalOnly ? 'contents' : 'flex min-h-0 flex-1'}>
          <main className={modalOnly ? 'contents' : 'flex min-w-0 flex-1 flex-col'}>
            <RetainedOverlay>{editor ? (
              <WorkspaceDialog title={editor.id ? 'Edit bot' : 'New bot'} closeLabel="Close editor" busy={busy} suspended={confirming} onClose={closeEditor} initialFocus={nameRef}>
                  <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); let saved: TakoBot | undefined; void action(async () => { saved = await api.saveBot(editor); }).then((ok) => { if (ok && saved) { setEditor(null); setSelected(saved.id); onSelected(saved.id); } }); }}>
                    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
                      <fieldset disabled={busy} className="min-w-0 space-y-4 border-0">
                        <div className="space-y-1.5"><label className="wt-label" htmlFor="bot-name">Name</label><input id="bot-name" ref={nameRef} className="wt-input w-full" required value={editor.name} onChange={(e) => setEditor({ ...editor, name: e.target.value })} /></div>
                        <div className="space-y-1.5"><label className="wt-label" htmlFor="bot-identity">Identity <span className="font-normal opacity-60">[Optional]</span></label><textarea id="bot-identity" placeholder="Who it is and what it does" className="wt-input w-full resize-y" rows={3} value={editor.instructions} onChange={(e) => setEditor({ ...editor, instructions: e.target.value })} /></div>
                        <div className="space-y-1.5"><span className="wt-label">Provider</span><TakoSelect ariaLabel="Provider" value={editor.provider} onChange={(provider) => setEditor({ ...editor, provider, account_id: '' })} className="wt-picker w-full" options={[{ value: 'codex', label: 'Codex' }, { value: 'antigravity', label: 'Antigravity' }]} /></div>
                        <div className="space-y-1.5"><span className="wt-label">Account</span><TakoSelect ariaLabel="Account" value={editor.account_id} onChange={(account_id) => setEditor({ ...editor, account_id })} className="wt-picker w-full" options={[{ value: '', label: 'Choose account' }, ...accounts.filter((a) => a.provider === editor.provider).map((a) => ({ value: a.id, label: a.display_name }))]} /></div>
                        <div className="space-y-1.5"><span className="wt-label">Project</span><TakoSelect ariaLabel="Project" value={editor.project_id} onChange={(project_id) => setEditor({ ...editor, project_id })} className="wt-picker w-full" options={[{ value: '', label: 'Choose folder instead' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} /></div>
                        {!editor.project_id && <div className="space-y-1.5"><label className="wt-label" htmlFor="bot-folder">Working folder</label><input id="bot-folder" className="wt-input w-full" required value={editor.cwd} onChange={(e) => setEditor({ ...editor, cwd: e.target.value })} /></div>}
                        <div className="space-y-1.5"><label className="wt-label" htmlFor="bot-group">Group <span className="font-normal opacity-60">[Optional]</span></label><input id="bot-group" className="wt-input w-full" value={editor.group || ''} onChange={(e) => setEditor({ ...editor, group: e.target.value })} /></div>
                        {editor.id && <button type="button" className="text-xs text-red-300" onClick={() => void (async () => { setConfirming(true); try { if (await showConfirm({ title: `Remove ${editor.name}?`, description: 'Existing run history is retained.', confirmLabel: 'Remove', danger: true }) && await action(() => api.deleteBot(editor.id))) { setEditor(null); setSelected(''); onSelected(''); onClose(); } } finally { setConfirming(false); } })()}>Remove bot</button>}
                      </fieldset>
                    </div>
                    <footer className="shrink-0 space-y-3 border-t border-[var(--border-subtle)] px-6 py-4">
                      {error && <div role="alert" className="rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300">{error}</div>}
                      <div className="flex items-center justify-between gap-3"><span role="status" className="text-xs text-[var(--fg-secondary)]">{busy ? 'Saving bot?' : ''}</span><button type="submit" className="wt-primary" disabled={busy || !editor.name.trim() || !editor.account_id || (!editor.project_id && !editor.cwd.trim())}>{editor.id ? 'Save' : 'Create'}</button></div>
                    </footer>
                  </form>
              </WorkspaceDialog>
            ) : bot ? <>
              <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3"><button className={button} aria-label="Back to workspace" onClick={onClose}><ChevronLeft size={18} /></button><span className="grid size-7 place-items-center rounded-full bg-[#49687a]"><Bot size={16} /></span><h2 className="flex-1 truncate font-semibold">{bot.name}</h2><button className={button} onClick={() => { setError(''); setEditor(bot); }}>Edit</button></div>
              <div className="flex-1 space-y-5 overflow-y-auto p-5">{!botRuns.length && <div className="flex h-full flex-col items-center justify-center gap-3 text-center"><span className="grid size-14 place-items-center rounded-2xl bg-[#49687a]"><Bot size={28} /></span><p className="text-lg font-semibold">{bot.name}</p><p className="text-sm text-[#999]">Send a message to start a conversation.</p></div>}{botRuns.map((run) => <article key={run.id} className="space-y-2 text-sm"><p className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-xl bg-[#303030] p-3">{run.prompt}</p><p className="text-xs text-[#999]">{run.status} · {new Date(run.created_at).toLocaleString()}</p>{run.error && <p className="text-red-300">{run.error}</p>}{outputs[run.id] ? <pre className="whitespace-pre-wrap break-words font-sans text-[#ddd]">{outputs[run.id]}</pre> : run.terminal_id && ['completed', 'failed'].includes(run.status) ? <CompletedResponse id={run.id} scope={scope} /> : null}<div className="flex gap-2">{run.terminal_id && <button className={button} onClick={() => void action(async () => { const result = await api.botRunOutput(run.id); setOutputs((old) => ({ ...old, [run.id]: responseText(result.output) })); })}>Read response</button>}{['queued', 'starting', 'running'].includes(run.status) && <button className={button} disabled={busy} onClick={() => void action(() => api.stopBotRun(run.id))}>Stop run</button>}</div></article>)}</div>
              <form className="border-t border-white/10 p-4" onSubmit={(e) => { e.preventDefault(); const text = prompt.trim(); if (text) void action(() => api.sendBotMessage(bot.id, text)).then((ok) => { if (ok) setPrompt(''); }); }}>{error && <p role="alert" className="mb-2 text-sm text-red-300">{error}</p>}{runs.error && <p role="alert" className="mb-2 text-sm text-red-300">{runs.error.message}</p>}<div className="flex items-end gap-2"><textarea className={input} aria-label="Message" rows={2} placeholder="Ask this bot…" value={prompt} onChange={(e) => setPrompt(e.target.value)} /><button className={`${button} bg-[#eee] text-[#161616] hover:bg-white`} aria-label="Send" disabled={busy || !prompt.trim()}><Send size={17} /></button></div></form>
            </> : modalOnly ? null : <div className="m-auto text-center text-sm text-[#999]"><Bot className="mx-auto mb-3" size={32} /><p>Select a bot or create one to get started.</p></div>}</RetainedOverlay>
          </main>
        </div>
    </div>
  );
}

