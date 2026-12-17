import {menuTrigger} from './overlays/RadixOverlays';
import { MenuSurface, RetainedOverlay } from './overlays/RadixOverlays';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, CheckCheck, ChevronDown, CircleCheck, CircleDashed, MessageCircleQuestion, ListFilter, Mail, MailOpen, Search, Trash2, X } from 'lucide-react';
import type { Account, SessionSummary, TerminalInfo } from '../api/client';
import { activityInboxEntries, type InboxEntry, type InboxMark } from '../utils/activityInbox';
import { notificationStore } from '../utils/notifications';
import { useTranslation } from '../i18n';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { TakoTooltip } from './TakoTooltip';

const marksKey = 'tako_activity_inbox_marks_v1';
const filterKey = 'tako_activity_inbox_filter_v1';
function saved<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
type Filter = 'all' | 'attention' | 'done' | 'failed';

export function ActivityInbox({ terminals, accounts, sessions, onAttachTerminal }: {
  terminals: TerminalInfo[]; accounts: Account[]; sessions: SessionSummary[];
  onAttachTerminal: (terminal: TerminalInfo) => void;
}) {
  const { t } = useTranslation();
  const snapshot = useSyncExternalStore(notificationStore.subscribe, notificationStore.getSnapshot);
  const [marks, setMarks] = useState<Record<string, InboxMark>>(() => saved(marksKey, {}));
  const [filter, setFilter] = useState<Filter>(() => saved(filterKey, 'all'));
  const [unreads, setUnreads] = useState(() => saved('tako_activity_unreads_v1', false));
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [menu, setMenu] = useState<'select' | 'status' | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  const [kept, setKept] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  const ranks = useRef(new Map<string, boolean>());
  const anchor = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => { if (restoreFocus.current) { restoreFocus.current = false; if (selectRef.current && !selectRef.current.disabled) selectRef.current.focus(); else scrollRef.current?.focus(); } });
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 30000); return () => clearInterval(timer); }, []);
  useEffect(() => { localStorage.setItem(marksKey, JSON.stringify(marks)); window.dispatchEvent(new Event('tako:activity-inbox-marks')); }, [marks]);
  useEffect(() => { localStorage.setItem(filterKey, JSON.stringify(filter)); }, [filter]);
  useEffect(() => { localStorage.setItem('tako_activity_unreads_v1', JSON.stringify(unreads)); }, [unreads]);

  const entries = useMemo(() => activityInboxEntries(terminals, accounts, sessions, snapshot.history, marks, now), [terminals, accounts, sessions, snapshot, marks, now]);
  // Reading during a visit must not move the row under the pointer.
  useEffect(() => { for (const item of entries) if (!ranks.current.has(item.key)) ranks.current.set(item.key, item.read); }, [entries]);
  const shown = entries.filter((entry) => (filter === 'all' || entry.status === filter) &&
    (!unreads || !entry.read || entry.todo || kept.has(entry.key)) &&
    `${entry.title} ${entry.preview} ${entry.workspace}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(ranks.current.get(a.key) ?? a.read) - Number(ranks.current.get(b.key) ?? b.read) || b.timestamp - a.timestamp);
  const pickable = shown.filter((entry) => !entry.todo);
  const selected = pickable.filter((entry) => picked.has(entry.key));
  useEffect(() => { if (selectRef.current) selectRef.current.indeterminate = selected.length > 0 && selected.length < pickable.length; }, [selected.length, pickable.length]);
  const unread = entries.filter((entry) => !entry.todo && !entry.read);
  const labels: Record<Filter, string> = { all: t('activityInbox.all', 'All'), attention: t('activityInbox.attention', 'Needs you'), done: t('activityInbox.done', 'Done'), failed: t('activityInbox.failed', 'Failed') };
  const change = (rows: InboxEntry[], action: 'read' | 'unread' | 'clear') => {
    if (picked.size > 0 || action === 'clear') restoreFocus.current = true;
    const actionable = rows.filter((row) => !row.todo);
    if (unreads && action === 'read') setKept((previous) => new Set([...previous, ...actionable.map((row) => row.key)]));
    setMarks((previous) => { const next = { ...previous }; for (const row of actionable) next[row.key] = action === 'clear' ? { ...next[row.key], cleared: true } : { ...next[row.key], read: action === 'read' }; return next; });
    const ids = actionable.flatMap((row) => row.notificationIds);
    if (action === 'clear') notificationStore.dismiss(ids); else notificationStore.setRead(ids, action === 'read');
    setPicked(new Set());
  };
  const resetFilters = () => { setFilter('all'); setSearch(''); setSearchOpen(false); setUnreads(false); setKept(new Set()); ranks.current.clear(); };
  const open = (entry: InboxEntry) => { setOpened(entry.key); if (!entry.todo) change([entry], 'read'); if (entry.terminal) onAttachTerminal(entry.terminal); else if (entry.notification && !entry.notification.terminalId) notificationStore.jumpTo(entry.notification); };
  const togglePick = (entry: InboxEntry, range: boolean) => {
    setPicked((previous) => { const next = new Set(previous); const from = pickable.findIndex((row) => row.key === anchor.current); const to = pickable.findIndex((row) => row.key === entry.key); const rows = range && from >= 0 ? pickable.slice(Math.min(from, to), Math.max(from, to) + 1) : [entry]; for (const row of rows) { if (previous.has(entry.key)) next.delete(row.key); else next.add(row.key); } return next; }); anchor.current = entry.key;
  };
  const iconButton = (label: string, icon: React.ReactNode, run: () => void, disabled = false) => <TakoTooltip content={label} sideOffset={6}><span className="inline-flex"><button type="button" aria-label={label} title={undefined} disabled={disabled} className="activity-icon-button" onClick={run}>{icon}</button></span></TakoTooltip>;
  const timeAgo = (timestamp: number) => { const minutes = Math.max(0, Math.floor((now - timestamp) / 60000)); return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`; };
  return <section aria-label={t('appRail.activity', 'Activity')} className="activity-inbox flex h-full min-h-0 flex-col bg-[#2a2a2a] text-[#f0f0f0]">
    <header className="mt-2 flex h-8 shrink-0 items-center gap-1.5 px-2 text-xs font-semibold text-[#acacac]">
      <span className="pl-2 text-[#acacac]/80">{t('appRail.activity', 'Activity')}</span>{shown.length > 0 && <span className="text-xs font-normal text-[#acacac]/70">{shown.length}</span>}<span className="flex-1" />
      {iconButton(t('notifications.markAllRead', 'Mark all read'), <CheckCheck size={14} strokeWidth={2.25} />, () => change(unread, 'read'), unread.length === 0)}
    </header>
    {(entries.length > 0 || filter !== 'all') && <div ref={toolbarRef} className="relative shrink-0 px-2 pt-0.5 pb-1.5">
      <div className="flex h-6 min-w-0 items-center gap-1">
        <div className="flex h-6 shrink-0 items-center rounded-md border border-white/10 bg-black/10">
          <input ref={selectRef} type="checkbox" className="mx-1.5 size-3 accent-[#acacac]" aria-label="Select rows" disabled={!pickable.length} checked={pickable.length > 0 && selected.length === pickable.length} onChange={() => setPicked(new Set(selected.length === pickable.length ? [] : pickable.map((row) => row.key)))} />
          <button data-menu="select" className="activity-icon-button !w-5 border-l border-white/10" aria-label="Select by" aria-haspopup="menu" aria-expanded={menu === 'select'} {...menuTrigger(() => setMenu(menu === 'select' ? null : 'select'))}><ChevronDown size={12}/></button>
        </div>
        {selected.length ? <><span className="min-w-0 flex-1 truncate text-xs">{selected.length} selected</span>{iconButton('Mark as read', <MailOpen size={14}/>, () => change(selected, 'read'), selected.every((row) => row.read))}{iconButton('Mark as unread', <Mail size={14}/>, () => change(selected, 'unread'), selected.every((row) => !row.read))}{iconButton('Clear', <Trash2 size={14}/>, () => change(selected, 'clear'))}</> : <>
          <button className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-white/5 ${unreads ? 'bg-white/10' : ''}`} aria-pressed={unreads} onClick={() => { setUnreads(!unreads); setKept(new Set()); ranks.current.clear(); }}><Mail size={13}/><span>Unreads</span></button>
          <button data-menu="status" className="flex h-6 items-center gap-1 rounded-md px-1 text-xs hover:bg-white/5" aria-label="Filter status" aria-haspopup="menu" aria-expanded={menu === 'status'} {...menuTrigger(() => setMenu(menu === 'status' ? null : 'status'))}><ListFilter size={13}/>{labels[filter]}<ChevronDown size={11}/></button>
          <span className="flex-1"/>{iconButton('Search activity', <Search size={14}/>, () => { setSearchOpen(!searchOpen); if (searchOpen) setSearch(''); else requestAnimationFrame(() => searchRef.current?.focus()); })}
        </>}
      </div>
      <RetainedOverlay>{menu && <MenuSurface role="menu" className="activity-filter-menu tako-menu" onClose={()=>setMenu(null)} anchor={toolbarRef.current?.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`)} sideOffset={4}>
        {(menu === 'status' ? ['all', 'attention', 'done', 'failed'] : ['all', 'none', 'read', 'unread']).map((value) => {
          const count = menu === 'status' || value === 'none' ? undefined : pickable.filter((row) => value === 'all' || (value === 'read' && row.read) || (value === 'unread' && !row.read)).length;
          return <React.Fragment key={value}>
            {menu === 'select' && value === 'read' && <div role="separator" />}
            <button type="button" role="menuitem" aria-label={menu === 'status' ? labels[value as Filter] : value[0].toUpperCase() + value.slice(1)} disabled={menu === 'select' && (value === 'none' ? selected.length === 0 : count === 0)} onClick={() => {
              if (menu === 'status') setFilter(value as Filter);
              else setPicked(new Set(pickable.filter((row) => value === 'all' || (value === 'read' && row.read) || (value === 'unread' && !row.read)).map((row) => row.key)));
              setMenu(null);
            }}>
              <span>{menu === 'status' ? labels[value as Filter] : value[0].toUpperCase() + value.slice(1)}</span>
              {count !== undefined && <span className="ml-auto text-xs tabular-nums text-[#acacac]">{count}</span>}
              {menu === 'status' && filter === value && <Check size={14} className="ml-auto" aria-hidden="true" />}
            </button>
          </React.Fragment>;
        })}
      </MenuSurface>}</RetainedOverlay>
      {(searchOpen || search) && <div className="mt-1 flex h-7 items-center gap-1 rounded-md border border-white/10 px-2"><Search size={13}/><input ref={searchRef} aria-label="Search activity" placeholder="Search activity" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); setSearchOpen(false); } }} className="min-w-0 flex-1 bg-transparent text-xs outline-none"/><button aria-label="Close search" onClick={() => { setSearch(''); setSearchOpen(false); }}><X size={13}/></button></div>}
    </div>}
    <div ref={scrollRef} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-1.5 pb-2 outline-none">
      {shown.length ? <div role="list" aria-label="Activity" data-picking={selected.length > 0} onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('input,[data-activity-actions]') || event.metaKey || event.ctrlKey || event.altKey) return;
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-activity-open]')]; const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'ArrowDown' || event.key === 'j' ? Math.min(rows.length - 1, index + 1) : event.key === 'ArrowUp' || event.key === 'k' ? Math.max(0, index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -1;
        if (next >= 0) { event.preventDefault(); rows[next]?.focus(); rows[next]?.scrollIntoView({ block: 'nearest' }); }
        const row = shown[index];
        if (row && ['u', 'e', 'Backspace', 'x'].includes(event.key)) { event.preventDefault(); if (event.key === 'x' && !row.todo) togglePick(row, event.shiftKey); else if (event.key === 'u') change([row], row.read ? 'unread' : 'read'); else if (event.key !== 'x') { const list = event.currentTarget; change([row], 'clear'); requestAnimationFrame(() => { const remaining = list.querySelectorAll<HTMLButtonElement>('[data-activity-open]'); remaining[Math.min(index, remaining.length - 1)]?.focus(); }); } }
        if (event.key === 'Escape') { event.preventDefault(); if (event.shiftKey) change(unread, 'read'); setPicked(new Set()); setOpened(null); }
      }}>{shown.map((entry) => <div role="listitem" key={entry.key} className="activity-inbox-row relative" data-picked={picked.has(entry.key)}>
        <button data-activity-open className="activity-inbox-open" data-opened={opened === entry.key} onClick={() => open(entry)}>
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-[#acacac]">{entry.provider === 'antigravity' ? <AntigravityIcon className="size-3.5"/> : <OpenAIIcon className="size-3.5"/>}</span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="flex min-w-0 items-start gap-2"><span className={`min-w-0 flex-1 truncate text-[13px] leading-5 ${entry.read ? 'font-medium' : 'font-semibold'}`}>{entry.title}</span>{entry.todo && <span className="rounded-sm border border-white/10 px-1 text-[10px] leading-4 text-[#acacac]">To do</span>}<time className="text-[11px] leading-5 text-[#acacac]" dateTime={new Date(entry.timestamp).toISOString()} title={new Date(entry.timestamp).toLocaleString()}>{timeAgo(entry.timestamp)}</time></span>
          {entry.preview && <span className="line-clamp-2 break-words text-[13px] leading-5 text-[#f0f0f0]/80">{entry.preview}</span>}
          <span className="flex min-w-0 items-center gap-1.5 pt-0.5 text-[11px] text-[#acacac]"><span data-activity-status={entry.status} className="inline-flex size-2.5 shrink-0 items-center justify-center" aria-hidden="true">{entry.status === 'attention' ? <MessageCircleQuestion size={10} className="text-[var(--agent-question,#f59e0b)]"/> : entry.status === 'failed' ? <span className="size-1.5 rounded-full bg-[#ff6568]"/> : entry.status === 'unconfirmed' ? <CircleDashed size={10} className="text-amber-500"/> : entry.read ? <Check size={10} className="text-[#acacac]/75"/> : <CircleCheck size={10} className="text-emerald-500"/>}</span><span className="truncate">{entry.status === 'attention' ? 'Waiting' : entry.status === 'unconfirmed' ? 'Unconfirmed' : labels[entry.status]} · {entry.workspace}</span></span></span>
        </button>
        {!entry.todo && <><input type="checkbox" aria-label={`Select ${entry.title}`} checked={picked.has(entry.key)} onClick={(event) => togglePick(entry, event.shiftKey)} onChange={() => {}} className="activity-row-checkbox absolute left-1.5 top-2 size-4 accent-[#acacac]"/>
        <div data-activity-actions className="activity-row-actions absolute right-1.5 top-1 flex items-center rounded-md border border-white/10 bg-[#222] p-px">{iconButton(entry.read ? 'Mark as unread' : 'Mark as read', entry.read ? <Mail size={14}/> : <MailOpen size={14}/>, () => change([entry], entry.read ? 'unread' : 'read'))}{iconButton('Clear notification', <Trash2 size={14}/>, () => change([entry], 'clear'))}</div></>}
      </div>)}</div> : <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
        <CheckCheck className="size-5 text-[#acacac]" aria-hidden="true"/>
        <span className="text-[13px] font-medium">{entries.length && (filter !== 'all' || search.trim()) ? t('activityInbox.noMatching', 'No matching activity') : t('activityInbox.caughtUp', 'You’re all caught up')}</span>
        {entries.length && (filter !== 'all' || search.trim()) ? <button className="text-xs text-[#acacac] underline" onClick={resetFilters}>Clear filters</button> : entries.length && unreads ? <button className="text-xs text-[#acacac] underline" onClick={() => { setUnreads(false); setKept(new Set()); }}>Show read activity</button> : <span className="text-xs leading-relaxed text-[#acacac]">{t('activityInbox.caughtUpDetail', 'Agents waiting on you, bots with tasks for you and finished work show up here. Running agents stay on their workspace cards.')}</span>}
      </div>}
    </div>
  </section>;
}
