import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  Pencil,
  Play,
  Plus,
  Search,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { TakoTooltip } from './TakoTooltip';
import { useTranslation } from '../i18n';
import { pushSyncedPref } from '../utils/syncedPrefs';

export interface QuickCommandItem {
  id: string;
  label: string;
  command: string;
  scope: 'project' | 'global';
  projectId?: string;
  lastRunAt?: number;
}

const STORAGE_KEY = 'tako_quick_commands_v1';

function loadQuickCommands(): QuickCommandItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQuickCommands(items: QuickCommandItem[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
  pushSyncedPref('quick_commands', items);
}

interface QuickCommandsMenuProps {
  paneActions?: boolean;
  onClosePane?: () => void;
  activeProjectId?: string;
  activeProjectName?: string;
  onRunCommand: (command: string, label: string) => void;
}

export const QuickCommandsMenu: React.FC<QuickCommandsMenuProps> = ({
  paneActions = false,
  onClosePane,
  activeProjectId,
  activeProjectName,
  onRunCommand,
}) => {
  const { t } = useTranslation();
  const [commands, setCommands] = useState<QuickCommandItem[]>(() => loadQuickCommands());

  useEffect(() => {
    const onUpdated = () => setCommands(loadQuickCommands());
    window.addEventListener('tako:quick-commands-updated', onUpdated);
    return () => window.removeEventListener('tako:quick-commands-updated', onUpdated);
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftCmd, setDraftCmd] = useState('');
  const [draftScope, setDraftScope] = useState<'project' | 'global'>('project');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ item: QuickCommandItem; x: number; y: number } | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!paneActions || !menuOpen) return;
    const frame = requestAnimationFrame(() => popoverRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [paneActions, menuOpen]);

  useEffect(() => {
    if (!menuOpen && !ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ctxMenu && ctxMenuRef.current && !ctxMenuRef.current.contains(target)) {
        setCtxMenu(null);
      }
      if (
        menuOpen &&
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target)) &&
        (!ctxMenuRef.current || !ctxMenuRef.current.contains(target))
      ) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCtxMenu(null);
        setMenuOpen(false);
        if (paneActions) containerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
      }
    };
    const onResize = () => {
      if (menuOpen && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const width = 320;
        const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
        setMenuPos({ top: rect.bottom + 6, left });
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [menuOpen, ctxMenu]);

  const visibleCommands = useMemo(() => {
    return commands.filter(
      (c) => c.scope === 'global' || (activeProjectId && c.projectId === activeProjectId),
    );
  }, [commands, activeProjectId]);

  const mostRecent = useMemo(() => {
    if (visibleCommands.length === 0) return null;
    return [...visibleCommands].sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0))[0];
  }, [visibleCommands]);

  const q = query.trim().toLowerCase();
  const filteredProject = useMemo(
    () =>
      visibleCommands.filter(
        (c) =>
          c.scope === 'project' &&
          (!q || c.label.toLowerCase().includes(q) || c.command.toLowerCase().includes(q)),
      ),
    [visibleCommands, q],
  );
  const filteredGlobal = useMemo(
    () =>
      visibleCommands.filter(
        (c) =>
          c.scope === 'global' &&
          (!q || c.label.toLowerCase().includes(q) || c.command.toLowerCase().includes(q)),
      ),
    [visibleCommands, q],
  );

  const persist = (next: QuickCommandItem[]) => {
    setCommands(next);
    saveQuickCommands(next);
  };

  const executeCommand = (item: QuickCommandItem) => {
    setMenuOpen(false);
    const next = commands.map((c) => (c.id === item.id ? { ...c, lastRunAt: Date.now() } : c));
    persist(next);
    onRunCommand(item.command, item.label);
  };

  const openAddDialog = () => {
    setMenuOpen(false);
    setEditingId(null);
    setDraftLabel('');
    setDraftCmd('');
    setDraftScope(activeProjectId ? 'project' : 'global');
    setDialogOpen(true);
  };

  const openEditDialog = (item: QuickCommandItem) => {
    setMenuOpen(false);
    setEditingId(item.id);
    setDraftLabel(item.label);
    setDraftCmd(item.command);
    setDraftScope(item.scope);
    setDialogOpen(true);
  };

  const deleteCommand = (id: string) => {
    persist(commands.filter((c) => c.id !== id));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = draftCmd.trim();
    if (!cmd) return;
    const label = draftLabel.trim() || cmd.split(/\s+/)[0];
    const scope: 'project' | 'global' = draftScope === 'project' && activeProjectId ? 'project' : 'global';
    if (editingId) {
      persist(
        commands.map((c) =>
          c.id === editingId
            ? {
                ...c,
                label,
                command: cmd,
                scope,
                projectId: scope === 'project' ? activeProjectId : undefined,
              }
            : c,
        ),
      );
    } else {
      const created: QuickCommandItem = {
        id: `qc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label,
        command: cmd,
        scope,
        projectId: scope === 'project' ? activeProjectId : undefined,
        lastRunAt: Date.now(),
      };
      persist([created, ...commands]);
    }
    setDialogOpen(false);
  };

  const copyCommand = (item: QuickCommandItem) => {
    navigator.clipboard.writeText(item.command).catch(() => {});
    setCopiedId(item.id);
    setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1200);
  };

  const renderCommandRow = (item: QuickCommandItem) => (
    <div
      key={item.id}
      role="menuitem"
      tabIndex={0}
      onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); executeCommand(item); } }}
      onClick={() => executeCommand(item)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setCtxMenu({
          item,
          x: Math.min(e.clientX, window.innerWidth - 180),
          y: Math.min(e.clientY, window.innerHeight - 160),
        });
      }}
      className="group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.08] cursor-pointer transition-colors"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <Play className="size-3 shrink-0 text-[#acacac] group-hover:text-[#f0f0f0]" fill="currentColor" strokeWidth={0} />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-[#f0f0f0] truncate">{item.label}</div>
          <div className="text-[10.5px] font-mono text-[#737373] truncate">{item.command}</div>
        </div>
      </div>
      <div
        className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => copyCommand(item)}
          title={copiedId === item.id ? t('common.copied', 'Copied') : t('quickCommands.copy', 'Copy command')}
          className="p-1 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
        >
          {copiedId === item.id ? <Check className="size-3 text-[#81b88b]" /> : <Copy className="size-3" />}
        </button>
        <button
          type="button"
          onClick={() => openEditDialog(item)}
          title={t('common.edit', 'Edit')}
          className="p-1 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
        >
          <Pencil className="size-3" />
        </button>
        <button
          type="button"
          onClick={() => deleteCommand(item.id)}
          title={t('common.delete', 'Delete')}
          className="p-1 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-rose-400 cursor-pointer"
        >
          <Trash2 className="size-3" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <div ref={containerRef} className={`relative hidden sm:inline-flex items-center ${paneActions ? '' : 'mr-1'}`}>
        {paneActions ? (
          <TakoTooltip content={t('app.paneActions', 'Pane Actions')}>
            <button
              type="button"
              data-pane-actions-menu-trigger=""
              aria-label={t('app.paneActions', 'Pane Actions')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => {
                const rect = containerRef.current!.getBoundingClientRect();
                const width = visibleCommands.length ? 320 : 224;
                setMenuPos({ top: rect.bottom + 4, left: Math.max(8, rect.right - width) });
                setQuery('');
                setMenuOpen((value) => !value);
              }}
              className="flex size-6 items-center justify-center rounded-md text-[#acacac] hover:bg-white/[0.06] hover:text-[#f0f0f0] cursor-pointer"
            ><Ellipsis className="size-4" /></button>
          </TakoTooltip>
        ) : visibleCommands.length === 0 ? (
          <TakoTooltip content={t('quickCommands.addTooltip', 'Add a quick shell command')}>
            <button
              type="button"
              onClick={openAddDialog}
              className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <Play className="size-3 shrink-0" />
              <span>{t('quickCommands.buttonLabel', 'Command')}</span>
            </button>
          </TakoTooltip>
        ) : (
          <div className="inline-flex items-center rounded-md border border-white/[0.08] bg-white/[0.03]">
            <TakoTooltip
              content={
                mostRecent
                  ? t('quickCommands.runTooltip', 'Run: {{cmd}}', { cmd: mostRecent.command })
                  : t('quickCommands.runDefault', 'Run quick command')
              }
            >
              <button
                type="button"
                disabled={!mostRecent}
                onClick={() => mostRecent && executeCommand(mostRecent)}
                onContextMenu={(e) => {
                  if (!mostRecent) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({
                    item: mostRecent,
                    x: Math.min(e.clientX, window.innerWidth - 180),
                    y: Math.min(e.clientY, window.innerHeight - 160),
                  });
                }}
                className="inline-flex h-6 items-center gap-1.5 rounded-l-md px-2 text-xs font-medium text-[#d4d4d4] hover:text-[#f0f0f0] hover:bg-white/[0.07] transition-colors cursor-pointer"
              >
                <Play className="size-2.5 shrink-0" fill="currentColor" strokeWidth={0} />
                <span className="max-w-[140px] truncate">{mostRecent?.label ?? 'Run'}</span>
              </button>
            </TakoTooltip>
            <TakoTooltip content={t('quickCommands.moreTooltip', 'Quick commands')}>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setMenuOpen((v) => {
                    const next = !v;
                    if (next && containerRef.current) {
                      const rect = containerRef.current.getBoundingClientRect();
                      const width = 320;
                      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
                      setMenuPos({ top: rect.bottom + 6, left });
                    }
                    return next;
                  });
                }}
                className={`inline-flex h-6 items-center justify-center rounded-r-md border-l border-white/[0.08] px-1.5 text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] transition-colors cursor-pointer ${
                  menuOpen ? 'bg-white/[0.1] text-[#f0f0f0]' : ''
                }`}
              >
                <ChevronDown className="size-3" strokeWidth={2.25} />
              </button>
            </TakoTooltip>
          </div>
        )}
      </div>

      {/* Quick Commands Popover Menu (Portaled so header overflow-hidden never clips it) */}
      {menuOpen &&
        menuPos &&
        createPortal(
          <div
            ref={popoverRef}
            role="menu"
            aria-label={paneActions ? t('app.paneActions', 'Pane Actions') : t('quickCommands.moreTooltip', 'Quick commands')}
            onKeyDown={(event) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.target instanceof HTMLInputElement) return;
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
              const index = items.indexOf(document.activeElement as HTMLElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}
            style={{ position: 'fixed', top: menuPos.top, left: menuPos.left }}
            className={`z-[90] ${paneActions && !visibleCommands.length ? 'w-56' : 'w-80'} rounded-[10px] p-1 tako-menu text-xs text-[#e5e5e5]`}
          >
            {visibleCommands.length > 1 && (
              <div className="flex h-7 items-center gap-1.5 rounded-md border border-white/[0.09] bg-[#171717] px-2 mb-1.5">
                <Search className="size-3 text-[#737373] shrink-0" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('quickCommands.searchPlaceholder', 'Search quick commands…')}
                  className="min-w-0 flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#737373] outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            )}

            <div className="max-h-64 overflow-y-auto space-y-1">
              {filteredProject.length > 0 && (
                <div>
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#737373]">
                    {activeProjectName || t('quickCommands.projectScope', 'Project')}
                  </div>
                  <div className="space-y-0.5">{filteredProject.map(renderCommandRow)}</div>
                </div>
              )}
              {filteredGlobal.length > 0 && (
                <div className={filteredProject.length > 0 ? 'pt-1 border-t border-white/[0.07]' : ''}>
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#737373]">
                    {t('quickCommands.globalScope', 'Global')}
                  </div>
                  <div className="space-y-0.5">{filteredGlobal.map(renderCommandRow)}</div>
                </div>
              )}
              {(!paneActions || visibleCommands.length > 0) && filteredProject.length === 0 && filteredGlobal.length === 0 && (
                <div className="py-3 text-center text-[11px] text-[#737373]">
                  {t('quickCommands.empty', 'No matching commands.')}
                </div>
              )}
            </div>

            <div className={visibleCommands.length ? 'mt-1 pt-1 border-t border-white/[0.08]' : ''}>
              <button
                type="button"
                role="menuitem"
                onClick={openAddDialog}
                className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-[#d4d4d4] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
              >
                <Plus className="size-3.5 text-[#acacac]" />
                <span>{t('quickCommands.addCommand', 'Add command')}</span>
              </button>
            </div>
            {onClosePane && <>
              <div role="separator" className="my-1 h-px bg-white/[0.08]" />
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onClosePane(); }} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[#ff6568] hover:bg-white/[0.08] cursor-pointer">
                <X className="size-4" />{t('app.closeSplitPane', 'Close split pane')}
              </button>
            </>}
          </div>,
          document.body,
        )}

      {/* Right-click Context Menu for Quick Command Item */}
      {ctxMenu &&
        createPortal(
          <div
            ref={ctxMenuRef}
            style={{ position: 'fixed', left: ctxMenu.x, top: ctxMenu.y }}
            className="z-[96] w-44 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5"
          >
            <button
              type="button"
              onClick={() => {
                const it = ctxMenu.item;
                setCtxMenu(null);
                executeCommand(it);
              }}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Play className="size-3 text-[#acacac]" fill="currentColor" strokeWidth={0} />
              <span>{t('quickCommands.run', 'Run')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const it = ctxMenu.item;
                setCtxMenu(null);
                copyCommand(it);
              }}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Copy className="size-3 text-[#acacac]" />
              <span>{t('quickCommands.copy', 'Copy command')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const it = ctxMenu.item;
                setCtxMenu(null);
                openEditDialog(it);
              }}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Pencil className="size-3 text-[#acacac]" />
              <span>{t('common.edit', 'Edit')}</span>
            </button>
            <div className="-mx-[5px] my-1 h-px bg-white/10" />
            <button
              type="button"
              onClick={() => {
                const it = ctxMenu.item;
                setCtxMenu(null);
                deleteCommand(it.id);
              }}
              className="w-full flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.08] text-rose-400 text-left cursor-pointer"
            >
              <Trash2 className="size-3" />
              <span>{t('common.delete', 'Delete')}</span>
            </button>
          </div>,
          document.body,
        )}

      {/* Add / Edit Quick Command Dialog */}
      {dialogOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[95] flex items-center justify-center tako-backdrop p-4"
            onClick={() => setDialogOpen(false)}
          >
            <div
              className="w-full max-w-md rounded-xl tako-dialog overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08]">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#f0f0f0]">
                  <TerminalIcon className="size-3.5 text-[#acacac]" />
                  <span>
                    {editingId
                      ? t('quickCommands.editTitle', 'Edit Quick Command')
                      : t('quickCommands.newTitle', 'New Quick Command')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDialogOpen(false)}
                  className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>

              <form onSubmit={handleSave} className="p-4 space-y-3.5 text-xs">
                <div>
                  <label className="block text-[11px] font-medium text-[#acacac] mb-1">
                    {t('quickCommands.labelField', 'Label')}
                  </label>
                  <input
                    autoFocus
                    value={draftLabel}
                    onChange={(e) => setDraftLabel(e.target.value)}
                    placeholder="e.g. Dev Server, Build UI, Test"
                    className="w-full h-8 rounded-md bg-[#141414] border border-white/[0.1] px-2.5 text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/25"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[#acacac] mb-1">
                    {t('quickCommands.commandField', 'Shell command')}
                  </label>
                  <input
                    required
                    value={draftCmd}
                    onChange={(e) => setDraftCmd(e.target.value)}
                    placeholder="e.g. pnpm dev"
                    className="w-full h-8 rounded-md bg-[#141414] border border-white/[0.1] px-2.5 font-mono text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/25"
                  />
                </div>

                {activeProjectId && (
                  <div>
                    <label className="block text-[11px] font-medium text-[#acacac] mb-1">
                      {t('quickCommands.scopeField', 'Scope')}
                    </label>
                    <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#141414] p-1 border border-white/[0.08]">
                      <button
                        type="button"
                        onClick={() => setDraftScope('project')}
                        className={`h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          draftScope === 'project'
                            ? 'bg-white/[0.12] text-[#f0f0f0]'
                            : 'text-[#acacac] hover:text-[#d4d4d4]'
                        }`}
                      >
                        {activeProjectName || t('quickCommands.thisProject', 'This project')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraftScope('global')}
                        className={`h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          draftScope === 'global'
                            ? 'bg-white/[0.12] text-[#f0f0f0]'
                            : 'text-[#acacac] hover:text-[#d4d4d4]'
                        }`}
                      >
                        {t('quickCommands.globalScope', 'Global')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setDialogOpen(false)}
                    className="h-7 px-3 rounded-md text-xs text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={!draftCmd.trim()}
                    className="h-7 px-3 rounded-md bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#0a0a0a] font-semibold text-xs cursor-pointer"
                  >
                    {editingId ? t('common.save', 'Save') : t('quickCommands.addCommand', 'Add command')}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
