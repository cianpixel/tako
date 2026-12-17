import {menuTrigger} from './overlays/RadixOverlays';
import { MenuSurface, RetainedOverlay } from './overlays/RadixOverlays';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Bell, Check, CheckCheck, ChevronDown, CircleCheck, CircleDashed, MessageCircleQuestion, ListFilter, Mail, MailOpen, Search, Trash2, X } from 'lucide-react';
import type { Account, SessionSummary, TerminalInfo } from '../api/client';
import { activityInboxEntries, mergeActivityHistory, type InboxEntry, type InboxMark } from '../utils/activityInbox';
import type { TakoNotification } from '../utils/notifications';
import { notificationStore } from '../utils/notifications';
import { useTranslation } from '../i18n';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { TakoTooltip } from './TakoTooltip';
import { activityMarksStorageKey, readActivityMarks, refreshActivityMarks, writeActivityMarks } from '../utils/activityMarks';

const filterKey = 'tako_activity_inbox_filter_v1';
function saved<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
type Filter = 'all' | 'attention' | 'done' | 'failed' | 'unconfirmed';

export function ActivityInbox({ terminals, accounts, sessions, hostHistory = [], historyUnavailable = false, onRetryHistory, onAttachTerminal }: {
  terminals: TerminalInfo[]; accounts: Account[]; sessions: SessionSummary[];
  hostHistory?: TakoNotification[];
  historyUnavailable?: boolean;
  onRetryHistory?: () => void;
  onAttachTerminal: (terminal: TerminalInfo) => void;
}) {
  const { t, lang } = useTranslation();
  const snapshot = useSyncExternalStore(notificationStore.subscribe, notificationStore.getSnapshot);
  const [marks, setMarks] = useState<Record<string, InboxMark>>(readActivityMarks);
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
  const focusRequest = useRef(0);
  useEffect(() => { if (restoreFocus.current) { restoreFocus.current = false; if (selectRef.current && !selectRef.current.disabled) selectRef.current.focus(); else scrollRef.current?.focus(); } });
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 30000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    const refresh = () => setMarks(readActivityMarks());
    const onStorage = (event: StorageEvent) => { if (event.key === activityMarksStorageKey()) refresh(); };
    window.addEventListener('tako:activity-inbox-marks', refresh);
    window.addEventListener('storage', onStorage);
    void refreshActivityMarks();
    return () => { window.removeEventListener('tako:activity-inbox-marks', refresh); window.removeEventListener('storage', onStorage); };
  }, []);
  useEffect(() => { localStorage.setItem(filterKey, JSON.stringify(filter)); }, [filter]);
  useEffect(() => { localStorage.setItem('tako_activity_unreads_v1', JSON.stringify(unreads)); }, [unreads]);

  const entries = useMemo(() => activityInboxEntries(terminals, accounts, sessions, mergeActivityHistory(snapshot.history, hostHistory), marks, now), [terminals, accounts, sessions, snapshot, hostHistory, marks, now]);
  // Reading during a visit must not move the row under the pointer.
  useEffect(() => { for (const item of entries) if (!ranks.current.has(item.key)) ranks.current.set(item.key, item.read); }, [entries]);
  const shown = entries.filter((entry) => (filter === 'all' || entry.status === filter) &&
    (!unreads || !entry.read || entry.todo || kept.has(entry.key)) &&
    `${entry.title} ${entry.preview} ${entry.workspace} ${entry.searchText || ''}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(ranks.current.get(a.key) ?? a.read) - Number(ranks.current.get(b.key) ?? b.read) || b.timestamp - a.timestamp);
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 86,
    getItemKey: (index) => shown[index]?.key ?? index,
    overscan: 6,
  });
  const pickable = shown.filter((entry) => !entry.todo);
  const selected = pickable.filter((entry) => picked.has(entry.key));
  useEffect(() => { if (selectRef.current) selectRef.current.indeterminate = selected.length > 0 && selected.length < pickable.length; }, [selected.length, pickable.length]);
  const unread = entries.filter((entry) => !entry.todo && !entry.read);
  const labels: Record<Filter, string> = { all: t('activityInbox.all', 'All'), attention: t('activityInbox.attention', 'Needs you'), done: t('activityInbox.done', 'Done'), failed: t('activityInbox.failed', 'Failed'), unconfirmed: t('activityInbox.unconfirmed', 'Unconfirmed') };
  const selectionLabels: Record<string, string> = { all: t('activityInbox.selectAll', 'All'), none: t('activityInbox.selectNone', 'None'), read: t('activityInbox.selectRead', 'Read'), unread: t('activityInbox.selectUnread', 'Unread') };
  const change = (rows: InboxEntry[], action: 'read' | 'unread' | 'clear') => {
    if (picked.size > 0 || action === 'clear') restoreFocus.current = true;
    const actionable = rows.filter((row) => !row.todo);
    if (unreads && action === 'read') setKept((previous) => new Set([...previous, ...actionable.map((row) => row.key)]));
    const next = readActivityMarks();
    for (const row of actionable) next[row.key] = action === 'clear' ? { ...next[row.key], cleared: true } : { ...next[row.key], read: action === 'read' };
    writeActivityMarks(next);
    setMarks(next);
    const ids = actionable.flatMap((row) => row.notificationIds);
    if (action === 'clear') notificationStore.dismiss(ids); else notificationStore.setRead(ids, action === 'read');
    setPicked(new Set());
  };
  const resetFilters = () => { setFilter('all'); setSearch(''); setSearchOpen(false); setUnreads(false); setKept(new Set()); ranks.current.clear(); };
  const open = (entry: InboxEntry) => { setOpened(entry.key); if (!entry.todo) change([entry], 'read'); if (entry.terminal) onAttachTerminal(entry.terminal); else if (entry.notification) notificationStore.jumpTo(entry.notification); };
  const togglePick = (entry: InboxEntry, range: boolean) => {
    setPicked((previous) => { const next = new Set(previous); const from = pickable.findIndex((row) => row.key === anchor.current); const to = pickable.findIndex((row) => row.key === entry.key); const rows = range && from >= 0 ? pickable.slice(Math.min(from, to), Math.max(from, to) + 1) : [entry]; for (const row of rows) { if (previous.has(entry.key)) next.delete(row.key); else next.add(row.key); } return next; }); anchor.current = entry.key;
  };
  const iconButton = (label: string, icon: React.ReactNode, run: () => void, disabled = false) => <TakoTooltip content={label} sideOffset={6}><span className="inline-flex"><button type="button" aria-label={label} title={undefined} disabled={disabled} className="activity-icon-button" onClick={run}>{icon}</button></span></TakoTooltip>;
  const timeAgo = (timestamp: number) => { const minutes = Math.max(0, Math.floor((now - timestamp) / 60000)); if (minutes < 1) return t('activityInbox.now', 'now'); const format = new Intl.RelativeTimeFormat(lang, { numeric: 'always', style: 'narrow' }); return minutes < 60 ? format.format(-minutes, 'minute') : minutes < 1440 ? format.format(-Math.floor(minutes / 60), 'hour') : format.format(-Math.floor(minutes / 1440), 'day'); };
  return <section aria-label={t('appRail.activity', 'Activity')} className="activity-inbox flex h-full min-h-0 flex-col bg-[#2a2a2a] text-[#f0f0f0]">
    <header className="mt-2 flex h-8 shrink-0 items-center gap-1.5 px-2 text-xs font-semibold text-[#acacac]">
      <span className="pl-2 text-[#acacac]/80">{t('appRail.activity', 'Activity')}</span>{shown.length > 0 && <span className="text-xs font-normal text-[#acacac]/70">{shown.length}</span>}<span className="flex-1" />
      {iconButton(t('notifications.markAllRead', 'Mark all read'), <CheckCheck size={14} strokeWidth={2.25} />, () => change(unread, 'read'), unread.length === 0)}
    </header>
    {historyUnavailable && <div role="status" className="mx-2 mb-1 rounded-md border border-amber-500/20 px-2 py-1.5 text-xs text-amber-200">
      {t('activityInbox.historyUnavailable', 'Could not load saved activity from this host.')}{' '}
      {onRetryHistory && <button className="underline" onClick={onRetryHistory}>{t('activityInbox.retry', 'Retry')}</button>}
    </div>}
    {(entries.length > 0 || filter !== 'all') && <div ref={toolbarRef} className="relative shrink-0 px-2 pt-0.5 pb-1.5">
      <div className="flex h-6 min-w-0 items-center gap-1">
        <div className="flex h-6 shrink-0 items-center rounded-md border border-white/10 bg-black/10">
          <input ref={selectRef} type="checkbox" className="mx-1.5 size-3 accent-[#acacac]" aria-label={t('activityInbox.selectRows', 'Select rows')} disabled={!pickable.length} checked={pickable.length > 0 && selected.length === pickable.length} onChange={() => setPicked(new Set(selected.length === pickable.length ? [] : pickable.map((row) => row.key)))} />
          <button data-menu="select" className="activity-icon-button !w-5 border-l border-white/10" aria-label={t('activityInbox.selectBy', 'Select by')} aria-haspopup="menu" aria-expanded={menu === 'select'} {...menuTrigger(() => setMenu(menu === 'select' ? null : 'select'))}><ChevronDown size={12}/></button>
        </div>
        {selected.length ? <><span className="min-w-0 flex-1 truncate text-xs">{t('activityInbox.selected', '{{count}} selected', { count: selected.length })}</span>{iconButton(t('activityInbox.markRead', 'Mark as read'), <MailOpen size={14}/>, () => change(selected, 'read'), selected.every((row) => row.read))}{iconButton(t('activityInbox.markUnread', 'Mark as unread'), <Mail size={14}/>, () => change(selected, 'unread'), selected.every((row) => !row.read))}{iconButton(t('activityInbox.clear', 'Clear'), <Trash2 size={14}/>, () => change(selected, 'clear'))}</> : <>
          <button className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-xs hover:bg-white/5 ${unreads ? 'bg-white/10' : ''}`} aria-pressed={unreads} onClick={() => { setUnreads(!unreads); setKept(new Set()); ranks.current.clear(); }}><Mail size={13}/><span>{t('activityInbox.unreads', 'Unreads')}</span></button>
          <button data-menu="status" className="flex h-6 items-center gap-1 rounded-md px-1 text-xs hover:bg-white/5" aria-label={t('activityInbox.filterStatus', 'Filter status')} aria-haspopup="menu" aria-expanded={menu === 'status'} {...menuTrigger(() => setMenu(menu === 'status' ? null : 'status'))}><ListFilter size={13}/>{labels[filter]}<ChevronDown size={11}/></button>
          <span className="flex-1"/>{iconButton(t('activityInbox.search', 'Search activity'), <Search size={14}/>, () => { setSearchOpen(!searchOpen); if (searchOpen) setSearch(''); else requestAnimationFrame(() => searchRef.current?.focus()); })}
        </>}
      </div>
      <RetainedOverlay>{menu && <MenuSurface role="menu" className="activity-filter-menu tako-menu" onClose={()=>setMenu(null)} anchor={toolbarRef.current?.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`)} sideOffset={4}>
        {(menu === 'status' ? ['all', 'attention', 'done', 'failed', 'unconfirmed'] : ['all', 'none', 'read', 'unread']).map((value) => {
          const count = menu === 'status' || value === 'none' ? undefined : pickable.filter((row) => value === 'all' || (value === 'read' && row.read) || (value === 'unread' && !row.read)).length;
          return <React.Fragment key={value}>
            {menu === 'select' && value === 'read' && <div role="separator" />}
            <button type="button" role="menuitem" aria-label={menu === 'status' ? labels[value as Filter] : selectionLabels[value]} disabled={menu === 'select' && (value === 'none' ? selected.length === 0 : count === 0)} onClick={() => {
              if (menu === 'status') setFilter(value as Filter);
              else setPicked(new Set(pickable.filter((row) => value === 'all' || (value === 'read' && row.read) || (value === 'unread' && !row.read)).map((row) => row.key)));
              setMenu(null);
            }}>
              <span>{menu === 'status' ? labels[value as Filter] : selectionLabels[value]}</span>
              {count !== undefined && <span className="ml-auto text-xs tabular-nums text-[#acacac]">{count}</span>}
              {menu === 'status' && filter === value && <Check size={14} className="ml-auto" aria-hidden="true" />}
            </button>
          </React.Fragment>;
        })}
      </MenuSurface>}</RetainedOverlay>
      {(searchOpen || search) && <div className="mt-1 flex h-7 items-center gap-1 rounded-md border border-white/10 px-2"><Search size={13}/><input ref={searchRef} aria-label={t('activityInbox.search', 'Search activity')} placeholder={t('activityInbox.search', 'Search activity')} value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); setSearchOpen(false); } }} className="min-w-0 flex-1 bg-transparent text-xs outline-none"/><button aria-label={t('activityInbox.closeSearch', 'Close search')} onClick={() => { setSearch(''); setSearchOpen(false); }}><X size={13}/></button></div>}
    </div>}
    <div ref={scrollRef} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-1.5 pb-2 outline-none">
      {shown.length ? <div role="list" aria-label="Activity" data-picking={selected.length > 0} onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('input,[data-activity-actions]') || event.metaKey || event.ctrlKey || event.altKey) return;
        const focusedKey = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-activity-key]')?.dataset.activityKey;
        const index = shown.findIndex((row) => row.key === focusedKey);
        const next = event.key === 'ArrowDown' || event.key === 'j' ? Math.min(shown.length - 1, index + 1) : event.key === 'ArrowUp' || event.key === 'k' ? Math.max(0, index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 : -1;
        if (next >= 0) {
          event.preventDefault();
          const list = event.currentTarget; const key = shown[next]?.key;
          const request = ++focusRequest.current;
          virtualizer.scrollToIndex(next, { align: 'auto' });
          const focusRow = (attempt: number) => {
            if (focusRequest.current !== request || !list.isConnected) return;
            const target = [...list.querySelectorAll<HTMLElement>('[data-activity-key]')].find((row) => row.dataset.activityKey === key);
            if (target) target.querySelector<HTMLButtonElement>('[data-activity-open]')?.focus();
            else if (attempt < 20) window.setTimeout(() => focusRow(attempt + 1), 20);
          };
          requestAnimationFrame(() => focusRow(0));
        }
        const row = shown[index];
        if (row && ['u', 'e', 'Backspace', 'x'].includes(event.key)) { event.preventDefault(); if (event.key === 'x' && !row.todo) togglePick(row, event.shiftKey); else if (event.key === 'u') change([row], row.read ? 'unread' : 'read'); else if (event.key !== 'x') { const list = event.currentTarget; const renderedIndex = [...list.querySelectorAll<HTMLButtonElement>('[data-activity-open]')].indexOf(document.activeElement as HTMLButtonElement); change([row], 'clear'); requestAnimationFrame(() => { const remaining = list.querySelectorAll<HTMLButtonElement>('[data-activity-open]'); remaining[Math.min(Math.max(0, renderedIndex), remaining.length - 1)]?.focus(); }); } }
        if (event.key === 'Escape') { event.preventDefault(); if (event.shiftKey) change(unread, 'read'); setPicked(new Set()); setOpened(null); }
      }} style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>{virtualizer.getVirtualItems().map((item) => { const entry = shown[item.index]; return <div role="listitem" key={entry.key} ref={virtualizer.measureElement} data-index={item.index} data-activity-key={entry.key} className="activity-inbox-row absolute left-0 top-0 w-full" style={{ transform: `translateY(${item.start}px)` }} data-picked={picked.has(entry.key)}>
        <button data-activity-open className="activity-inbox-open" data-opened={opened === entry.key} onClick={() => open(entry)}>
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-[#acacac]">{entry.provider === 'antigravity' ? <AntigravityIcon className="size-3.5"/> : entry.provider === 'codex' ? <OpenAIIcon className="size-3.5"/> : <Bell size={14}/>}</span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="flex min-w-0 items-start gap-2"><span className={`min-w-0 flex-1 truncate text-[13px] leading-5 ${entry.read ? 'font-medium' : 'font-semibold'}`}>{entry.title}</span>{entry.todo && <span className="rounded-sm border border-white/10 px-1 text-[10px] leading-4 text-[#acacac]">{t('activityInbox.todo', 'To do')}</span>}<time className="text-[11px] leading-5 text-[#acacac]" dateTime={new Date(entry.timestamp).toISOString()} title={new Date(entry.timestamp).toLocaleString()}>{timeAgo(entry.timestamp)}</time></span>
          {entry.preview && <span className="line-clamp-2 break-words text-[13px] leading-5 text-[#f0f0f0]/80">{entry.preview}</span>}
          <span className="flex min-w-0 items-center gap-1.5 pt-0.5 text-[11px] text-[#acacac]"><span data-activity-status={entry.status} className="inline-flex size-2.5 shrink-0 items-center justify-center" aria-hidden="true">{entry.status === 'attention' ? <MessageCircleQuestion size={10} className="text-[var(--agent-question,#f59e0b)]"/> : entry.status === 'failed' ? <span className="size-1.5 rounded-full bg-[#ff6568]"/> : entry.status === 'unconfirmed' ? <CircleDashed size={10} className="text-amber-500"/> : entry.read ? <Check size={10} className="text-[#acacac]/75"/> : <CircleCheck size={10} className="text-emerald-500"/>}</span><span className="truncate">{entry.status === 'attention' ? t('activityInbox.waiting', 'Waiting') : entry.status === 'unconfirmed' ? t('activityInbox.unconfirmed', 'Unconfirmed') : labels[entry.status]} · {entry.workspace}</span></span></span>
        </button>
        {!entry.todo && <><input type="checkbox" aria-label={`Select ${entry.title}`} checked={picked.has(entry.key)} onClick={(event) => togglePick(entry, event.shiftKey)} onChange={() => {}} className="activity-row-checkbox absolute left-1.5 top-2 size-4 accent-[#acacac]"/>
        <div data-activity-actions className="activity-row-actions absolute right-1.5 top-1 flex items-center rounded-md border border-white/10 bg-[#222] p-px">{iconButton(entry.read ? t('activityInbox.markUnread', 'Mark as unread') : t('activityInbox.markRead', 'Mark as read'), entry.read ? <Mail size={14}/> : <MailOpen size={14}/>, () => change([entry], entry.read ? 'unread' : 'read'))}{iconButton(t('activityInbox.clearNotification', 'Clear notification'), <Trash2 size={14}/>, () => change([entry], 'clear'))}</div></>}
      </div>; })}</div> : <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
        <CheckCheck className="size-5 text-[#acacac]" aria-hidden="true"/>
        <span className="text-[13px] font-medium">{entries.length && (filter !== 'all' || search.trim()) ? t('activityInbox.noMatching', 'No matching activity') : t('activityInbox.caughtUp', 'You’re all caught up')}</span>
        {entries.length && (filter !== 'all' || search.trim()) ? <button className="text-xs text-[#acacac] underline" onClick={resetFilters}>{t('activityInbox.clearFilters', 'Clear filters')}</button> : entries.length && unreads ? <button className="text-xs text-[#acacac] underline" onClick={() => { setUnreads(false); setKept(new Set()); }}>{t('activityInbox.showRead', 'Show read activity')}</button> : <span className="text-xs leading-relaxed text-[#acacac]">{t('activityInbox.caughtUpDetail', 'Agents waiting on you and finished work show up here. Running agents stay on their workspace cards.')}</span>}
      </div>}
    </div>
  </section>;
}
