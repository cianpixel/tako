import { ModalSurface } from './overlays/RadixOverlays';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Account, Project } from '../api/client';
import { OpenAIIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import {
  BarChart3,
  Columns2,
  ExternalLink,
  Folder,
  History,
  Plus,
  Power,
  Rows2,
  Search,
  Settings,
  Users,
} from 'lucide-react';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  group: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  projects: Project[];
  accounts: Account[];
  onSelectProject: (id: string) => void;
  onNewWorkspace: () => void;
  onNewShell: () => void;
  onStartCodex: (accountId?: string) => void;
  onSplit: (dir: 'vertical' | 'horizontal') => void;
  onOpenExternal: () => void;
  onSwitchSidebar: (tab: 'projects' | 'history' | 'accounts' | 'usage') => void;
  onOpenSettings: () => void;
  onStopDaemon: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  projects,
  accounts,
  onSelectProject,
  onNewWorkspace,
  onNewShell,
  onStartCodex,
  onSplit,
  onOpenExternal,
  onSwitchSidebar,
  onOpenSettings,
  onStopDaemon,
}) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {
        id: 'new-workspace',
        group: t('palette.groupWorkspace', 'Workspace'),
        label: t('palette.actNewWorkspace', 'New Workspace (Create a new Git Worktree)'),
        hint: 'Ctrl+Shift+N',
        icon: <Plus className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: onNewWorkspace,
      },
      {
        id: 'new-shell',
        group: t('palette.groupTerminal', 'Terminal'),
        label: t('palette.actNewShell', 'Open a new native shell in the current Workspace'),
        hint: 'Ctrl+Shift+T',
        icon: <Plus className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: onNewShell,
      },
      {
        id: 'start-codex-default',
        group: t('palette.groupTerminal', 'Terminal'),
        label: t('palette.actStartCodexDefault', 'Start Codex CLI (Workspace default account)'),
        hint: 'Ctrl+Shift+K',
        icon: <OpenAIIcon className="w-3.5 h-3.5 text-[#e5e5e5]" />,
        run: () => onStartCodex(),
      },
      {
        id: 'split-v',
        group: t('palette.groupLayout', 'Layout'),
        label: t('palette.actSplitV', 'Split Pane Vertically (Side-by-side)'),
        hint: 'Ctrl+Shift+\\',
        icon: <Columns2 className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSplit('vertical'),
      },
      {
        id: 'split-h',
        group: t('palette.groupLayout', 'Layout'),
        label: t('palette.actSplitH', 'Split Pane Horizontally (Top / Bottom)'),
        hint: 'Ctrl+Shift+-',
        icon: <Rows2 className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSplit('horizontal'),
      },
      {
        id: 'open-external',
        group: t('palette.groupTerminal', 'Terminal'),
        label: t('palette.actOpenExternalPortable', 'Open current directory in an external terminal'),
        icon: <ExternalLink className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: onOpenExternal,
      },
      {
        id: 'nav-history',
        group: t('palette.groupNavigation', 'Navigation'),
        label: t('palette.actNavHistory', 'Open Agent Session History & FTS5 Search'),
        hint: 'Ctrl+Shift+H',
        icon: <History className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSwitchSidebar('history'),
      },
      {
        id: 'nav-accounts',
        group: t('palette.groupNavigation', 'Navigation'),
        label: t('palette.actNavAccounts', 'Manage Accounts (Codex / AGY)'),
        icon: <Users className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSwitchSidebar('accounts'),
      },
      {
        id: 'nav-usage',
        group: t('palette.groupNavigation', 'Navigation'),
        label: t('palette.actNavUsage', 'View Usage, Rate Limits (5h / 7d) & Token Analytics'),
        icon: <BarChart3 className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSwitchSidebar('usage'),
      },
      {
        id: 'open-settings',
        group: t('palette.groupSettings', 'Settings'),
        label: t(
          'palette.actOpenSettings',
          'Open Settings (General, Language, Terminal, Accounts, Remote, Shortcuts)',
        ),
        hint: 'Ctrl+,',
        icon: <Settings className="w-3.5 h-3.5 text-[#d4d4d4]" />,
        run: onOpenSettings,
      },
    ];

    for (const acc of accounts.filter((a) => a.provider === 'codex')) {
      list.push({
        id: `codex-acc-${acc.id}`,
        group: t('palette.groupCodexAccount', 'Start Codex with Specific Account'),
        label: `Start Codex — ${acc.display_name}`,
        hint: acc.status,
        icon: <OpenAIIcon className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onStartCodex(acc.id),
      });
    }

    for (const p of projects) {
      list.push({
        id: `prj-${p.id}`,
        group: t('palette.groupSwitchProject', 'Switch Project'),
        label: p.name,
        hint: p.display_path,
        icon: <Folder className="w-3.5 h-3.5 text-[#a3a3a3]" />,
        run: () => onSelectProject(p.id),
      });
    }

    list.push({
      id: 'stop-daemon',
      group: t('palette.groupDaemon', 'Daemon'),
      label: t('palette.actStopDaemon', 'Stop Go Daemon (Terminates all running terminals)'),
      icon: <Power className="w-3.5 h-3.5 text-red-400" />,
      run: onStopDaemon,
    });

    return list;
  }, [
    t,
    projects,
    accounts,
    onNewWorkspace,
    onNewShell,
    onStartCodex,
    onSplit,
    onOpenExternal,
    onSwitchSidebar,
    onOpenSettings,
    onSelectProject,
    onStopDaemon,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.hint && a.hint.toLowerCase().includes(q)) ||
        a.group.toLowerCase().includes(q),
    );
  }, [actions, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(i + 1, Math.max(filtered.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && filtered[selectedIdx]) {
      e.preventDefault();
      filtered[selectedIdx].run();
      onClose();
    }
  };

  return (
    <ModalSurface className="fixed inset-0 z-50 flex items-start justify-center pt-20 tako-backdrop p-4" onClose={onClose}>
      <div
        className="w-full max-w-lg rounded-[12px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-white/[0.07]">
          <Search className="w-4 h-4 text-[#737373]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('palette.placeholder', 'Type a command, project, or account...')}
            className="flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none"
          />
          <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-[#acacac] font-mono">ESC</kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 && (
            <div className="text-xs text-[#737373] text-center py-6">
              {t('palette.empty', 'No matching commands found.')}
            </div>
          )}
          {filtered.map((item, idx) => (
            <button
              key={item.id}
              onClick={() => {
                item.run();
                onClose();
              }}
              onMouseEnter={() => setSelectedIdx(idx)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                idx === selectedIdx ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#b8b8b8] hover:bg-white/[0.04]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </div>
              {item.hint && <span className="text-[10px] font-mono text-[#737373] truncate max-w-40">{item.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </ModalSurface>
  );
};
