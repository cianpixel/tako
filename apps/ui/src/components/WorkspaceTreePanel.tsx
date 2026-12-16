import {useDocumentVisible} from '../hooks/useDocumentVisible';
import {useSessionListOptions} from '../hooks/useSessionListOptions';
import { loadSettings } from '../utils/settings';
import { useStartupBackground } from '../utils/startup';
import { resolveTerminalProvider } from '../utils/terminalProvider';
import { liveActivityTerminals, terminalActivitySession } from '../utils/terminalActivityIdentity';
import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, Project, resolveEffectiveAgentState, TerminalInfo, Worktree } from '../api/client';
import { normalizePathKey, pathsMatch } from '../utils/workspaceNames';
import { notificationStore } from '../utils/notifications';
import { pushSyncedPref } from '../utils/syncedPrefs';
import { registerAddedProjects } from '../utils/registerAddedProjects';
import type { AddProjectEntryRequest, AddProjectEntryRequestInput } from './AddProjectModal';
import {loadAddProjectModal,loadFolderPickerModal,loadDeleteWorktreeDialog,loadSettingsModal,loadCreateWorktreeModal,onCodeIntent} from '../utils/uiCodeLoaders';
const AddProjectModal=lazy(loadAddProjectModal);
const FolderPickerModal=lazy(loadFolderPickerModal);
const DeleteWorktreeDialog=lazy(loadDeleteWorktreeDialog);
import { showAlert, showConfirm, showPrompt } from './AppDialog';
import {shouldSkipCleanWorktreeDeleteConfirm} from '../utils/worktreeDeletion';
import { TakoTooltip } from './TakoTooltip';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { TakoLogo } from './TakoLogo';
import { useTranslation } from '../i18n';
import {
  Activity,
  Bell,
  BellOff,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Code2,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  Kanban,
  LayoutDashboard,
  MessageCircleQuestion,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Shapes,
  SlidersHorizontal,
  Smartphone,
  Terminal as TerminalIcon,
  Trash2,
  Users,
  X,
  GitFork,
  Loader2,
  LocateFixed,
} from 'lucide-react';

const GENERIC_TERMINAL_TITLES = new Set([
  '',
  'codex',
  'agy',
  'antigravity',
  'claude',
  'powershell',
  'pwsh',
  'cmd',
  'bash',
  'zsh',
  'terminal',
]);

function unwrapHandoffTitle(raw?: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const m = s.match(/^\[CONTEXT HANDOFF from session [^\s(]+\s*\(([^)]+)\)\]/i);
  if (m && m[1]?.trim()) return m[1].trim();
  const g = s.match(/Original Goal:\s*([^|\r\n]+)/i);
  if (g && g[1]?.trim()) return g[1].trim();
  return s;
}

function resolveTerminalDisplayTitle(termTitle?: string, sessionTitle?: string): string {
  const trimmedTerm = unwrapHandoffTitle(termTitle);
  if (trimmedTerm && !GENERIC_TERMINAL_TITLES.has(trimmedTerm.toLowerCase())) {
    return trimmedTerm;
  }
  return unwrapHandoffTitle(sessionTitle) || trimmedTerm || 'Agent';
}

export type ProjectIconKey = 'monogram' | 'folder' | 'git' | 'terminal' | 'code' | 'cpu' | 'globe' | 'circle';
export type WorkspaceStatusKey = '' | 'todo' | 'in-progress' | 'review' | 'done';

/**
 * Exact Tako FilledBellIcon from src/renderer/src/components/sidebar/workspace-card/identity/worktree-card-glyphs.tsx
 */
export function FilledBellIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M5.25 9A6.75 6.75 0 0 1 12 2.25 6.75 6.75 0 0 1 18.75 9v3.75c0 .526.214 1.03.594 1.407l.53.532a.75.75 0 0 1-.53 1.28H4.656a.75.75 0 0 1-.53-1.28l.53-.532A1.989 1.989 0 0 0 5.25 12.75V9Zm6.75 12a3 3 0 0 0 2.996-2.825.75.75 0 0 0-.748-.8h-4.5a.75.75 0 0 0-.748.8A3 3 0 0 0 12 21Z"
      />
    </svg>
  );
}

/**
 * Exact Tako Conductor board status SVGs from src/renderer/src/components/sidebar/workspace-status/presentation/workspace-status-icons.tsx
 */
export function ConductorDoneIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx={6} cy={6} r={5.1} fill="currentColor" />
      <path
        d="M4 6.05 5.25 7.25 8.05 4.7"
        stroke="white"
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ConductorReviewIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx={6} cy={6} r={4.9} fill="#171717" stroke="currentColor" strokeWidth={1.45} />
      <path
        d="M4.15 6.05 5.25 7.05 7.7 4.75"
        stroke="currentColor"
        strokeWidth={1.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ConductorProgressIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx={6} cy={6} r={4.9} fill="#171717" stroke="currentColor" strokeWidth={1.45} />
      <path d="M6 3.75v2.7" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" />
    </svg>
  );
}

export type WorktreeActivityStatus =
  | 'active'
  | 'working'
  | 'monitoring'
  | 'permission'
  | 'failed'
  | 'interrupted'
  | 'unconfirmed'
  | 'done'
  | 'inactive';

export type AgentDotState =
  | 'working'
  | 'monitoring'
  | 'permission'
  | 'failed'
  | 'interrupted'
  | 'unconfirmed'
  | 'done'
  | 'idle';

/**
 * Exact Tako AgentWorkingSpinner (CSS compositor rotation ring).
 */
export function AgentWorkingSpinner({ className = 'w-2 h-2' }: { className?: string }): React.JSX.Element {
  return (
    <span
      className={`block rounded-full border-2 border-yellow-500 border-t-transparent animate-spin shrink-0 ${className}`}
    />
  );
}

/**
 * Exact Tako StatusIndicator (used ONLY in the Workspace Card Status Lane in front of the workspace name).
 * Note from Tako: "Keep the agent identity icon separate; completion uses a check while sidebar StatusIndicator uses an emerald dot."
 */
export const WorkspaceStatusIndicator: React.FC<{ status: WorktreeActivityStatus }> = ({ status }) => {
  if (status === 'working') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Working">
        <AgentWorkingSpinner className="w-2 h-2" />
      </span>
    );
  }
  if (status === 'monitoring') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Monitoring background tasks">
        <Activity className="w-3 h-3 text-yellow-500" />
      </span>
    );
  }
  if (status === 'permission') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Needs attention">
        <MessageCircleQuestion className="w-3 h-3 text-orange-500" />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Failed">
        <span className="block w-1.5 h-1.5 rounded-full bg-red-500" />
      </span>
    );
  }
  if (status === 'interrupted') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Interrupted">
        <span className="block w-1.5 h-1.5 rounded-full bg-[#acacac]" />
      </span>
    );
  }
  if (status === 'unconfirmed') {
    return (
      <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" title="Couldn't confirm">
        <CircleDashed className="w-2.5 h-2.5 text-amber-500" />
      </span>
    );
  }
  return (
    <span
      className="inline-flex h-3 w-3 shrink-0 items-center justify-center"
      title={status === 'done' ? 'Done' : status === 'active' ? 'Active' : 'Inactive'}
    >
      <span
        className={`block w-2 h-2 rounded-full ${
          status === 'done' || status === 'active' ? 'bg-emerald-500' : 'bg-neutral-500/40'
        }`}
      />
    </span>
  );
};

/**
 * Exact Tako AgentStateDot (used inside Agent Rows, Multi-Agent Summary Pill, and Terminal Tabs).
 * Completion uses CircleCheck (✓) while idle/interrupted uses a neutral dot.
 */
export const AgentStateDot: React.FC<{ state: AgentDotState; size?: 'sm' | 'md' | 'lg' }> = ({
  state,
  size = 'sm',
}) => {
  const box = size === 'lg' ? 'h-3.5 w-3.5' : size === 'md' ? 'h-3 w-3' : 'h-2.5 w-2.5';
  const inner = size === 'lg' ? 'w-2.5 h-2.5' : size === 'md' ? 'w-2 h-2' : 'w-1.5 h-1.5';
  const icon = size === 'lg' ? 'w-3.5 h-3.5' : size === 'md' ? 'w-3 h-3' : 'w-2.5 h-2.5';

  if (state === 'working') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title="Working">
        <AgentWorkingSpinner className={inner} />
      </span>
    );
  }
  if (state === 'monitoring') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title="Monitoring">
        <Activity className={`text-yellow-500 ${icon}`} />
      </span>
    );
  }
  if (state === 'done') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title="Done">
        <CircleCheck className={`text-emerald-500 ${icon}`} />
      </span>
    );
  }
  if (state === 'unconfirmed') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title="Unconfirmed">
        <CircleDashed className={`text-amber-500 ${icon}`} />
      </span>
    );
  }
  if (state === 'permission') {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title="Waiting for input">
        <MessageCircleQuestion className={`text-orange-500 ${icon}`} />
      </span>
    );
  }
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${box}`} title={state}>
      <span
        className={`block rounded-full ${inner} ${
          state === 'failed'
            ? 'bg-red-500'
            : state === 'interrupted'
              ? 'bg-[#acacac]'
              : 'bg-neutral-500/40'
        }`}
      />
    </span>
  );
};

const PROJECT_ICON_ORDER: { key: ProjectIconKey; label: string }[] = [
  { key: 'monogram', label: 'Monogram (Tako)' },
  { key: 'folder', label: 'Folder' },
  { key: 'git', label: 'Git Repo' },
  { key: 'code', label: 'Code' },
  { key: 'terminal', label: 'Terminal' },
  { key: 'cpu', label: 'System / AI' },
  { key: 'globe', label: 'Web App' },
  { key: 'circle', label: 'Tako Ring' },
];

const WORKSPACE_STATUS_OPTIONS: {
  key: WorkspaceStatusKey;
  label: string;
  toneClass: string;
  renderIcon: (cls?: string) => React.ReactNode;
}[] = [
  {
    key: '',
    label: 'None (Default)',
    toneClass: 'text-[#acacac]',
    renderIcon: (cls = 'w-3.5 h-3.5') => <CircleDot className={cls} />,
  },
  {
    key: 'todo',
    label: 'Todo',
    toneClass: 'text-[#acacac]',
    renderIcon: (cls = 'w-3.5 h-3.5') => <Circle className={cls} />,
  },
  {
    key: 'in-progress',
    label: 'In Progress',
    toneClass: 'text-[#d4a300]',
    renderIcon: (cls = 'w-3.5 h-3.5') => <ConductorProgressIcon className={cls} />,
  },
  {
    key: 'review',
    label: 'In Review',
    toneClass: 'text-[#16a34a]',
    renderIcon: (cls = 'w-3.5 h-3.5') => <ConductorReviewIcon className={cls} />,
  },
  {
    key: 'done',
    label: 'Done',
    toneClass: 'text-[#c7a594]',
    renderIcon: (cls = 'w-3.5 h-3.5') => <ConductorDoneIcon className={cls} />,
  },
];

export interface ProjectUIMeta {
  customIcon?: string;
  icon?: ProjectIconKey;
  group?: string;
  hidden?: boolean;
  showHiddenWorktrees?: boolean;
  hiddenWorktreePaths?: string[];
  externalWorktreeVisibility?: 'hide' | 'show';
  externalWorktreePromptDismissed?: boolean;
}

export interface WorktreeUIMeta {
  displayName?: string;
  comment?: string;
  pinned?: boolean;
  unread?: boolean;
  muted?: boolean;
  sleeping?: boolean;
  status?: WorkspaceStatusKey;
  accountId?: string;
  parentPath?: string;
  managed?: boolean;
}

type ProjectUIMetaMap = Record<string, ProjectUIMeta>;
type WorktreeUIMetaMap = Record<string, WorktreeUIMeta>;

const PROJECT_META_KEY = 'tako_project_ui_meta_v1';
const WORKTREE_META_KEY = 'tako_worktree_ui_meta_v1';

function loadProjectMetaMap(): ProjectUIMetaMap {
  try {
    const raw = localStorage.getItem(PROJECT_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveProjectMetaMap(next: ProjectUIMetaMap) {
  localStorage.setItem(PROJECT_META_KEY, JSON.stringify(next));
  pushSyncedPref('project_meta', next);
  window.dispatchEvent(new Event('tako:project-meta-updated'));
}

export const WORKTREE_META_UPDATED_EVENT = 'tako:worktree-meta-updated';

function loadWorktreeMetaMap(): WorktreeUIMetaMap {
  try {
    const raw = localStorage.getItem(WORKTREE_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function getWorktreeCodexAccountId(wtPath?: string): string | undefined {
  const key = normalizePathKey(wtPath);
  if (!key) return undefined;
  return loadWorktreeMetaMap()[key]?.accountId || undefined;
}

export function clearWorktreeUnread(wtPath?: string): void {
  const key = normalizePathKey(wtPath);
  if (!key) return;
  const cur = loadWorktreeMetaMap();
  if (!cur[key]?.unread) return;
  const next: WorktreeUIMetaMap = {
    ...cur,
    [key]: { ...cur[key], unread: false },
  };
  saveWorktreeMetaMap(next);
}

function saveWorktreeMetaMap(next: WorktreeUIMetaMap) {
  localStorage.setItem(WORKTREE_META_KEY, JSON.stringify(next));
  pushSyncedPref('worktree_meta', next);
  window.dispatchEvent(new Event(WORKTREE_META_UPDATED_EVENT));
}

function formatShortTimeAgo(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

const TAKO_REPO_BADGE_PALETTE: { bg: string; fg: string }[] = [
  { bg: 'rgba(20, 184, 166, 0.22)', fg: '#72dcd0' }, // teal (like QU quytrinh, HY HelloYo)
  { bg: 'rgba(139, 92, 246, 0.22)', fg: '#ba9bf9' }, // purple (like EH evil-hunter-tycoon)
  { bg: 'rgba(34, 197, 94, 0.22)', fg: '#7ae09f' },  // green
  { bg: 'rgba(249, 115, 22, 0.22)', fg: '#fbab74' }, // orange
  { bg: 'rgba(234, 179, 8, 0.22)', fg: '#f3d16c' },  // yellow
  { bg: 'rgba(236, 72, 153, 0.22)', fg: '#f493c3' }, // pink
  { bg: 'rgba(59, 130, 246, 0.22)', fg: '#89b4fa' }, // blue
];

function getRepoMonogram(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter((w) => w.length > 0 && !['com', 'io', 'org', 'net', 'dev', 'git'].includes(w.toLowerCase()));
  if (words.length === 0) return name.slice(0, 2).toUpperCase() || '?';
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return words[0].slice(0, 2).toUpperCase();
}

function getRepoBadgeStyle(name: string): { bg: string; fg: string } {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return TAKO_REPO_BADGE_PALETTE[Math.abs(hash) % TAKO_REPO_BADGE_PALETTE.length];
}

function renderProjectIcon(iconKey: ProjectIconKey | undefined, active: boolean, projectName = '', customIcon?: string) {
  const cls = `size-4 shrink-0 ${active ? 'text-[#f0f0f0]' : 'text-[#acacac]'}`;
  if (customIcon) {
    if (/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(customIcon)) return <img src={customIcon} alt="" className="size-4 shrink-0 rounded-sm object-contain" />;
    if (!customIcon.startsWith('data:')) return <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center text-[15px] leading-none">{customIcon.slice(0,16)}</span>;
  }
  if (!iconKey || iconKey === 'monogram') {
    if (projectName.toLowerCase() === 'tako') {
      return <TakoLogo className="size-4 shrink-0" />;
    }
    const letters = getRepoMonogram(projectName || 'PR');
    const style = getRepoBadgeStyle(projectName || 'PR');
    return (
      <span
        style={{ backgroundColor: style.bg, color: style.fg }}
        className="size-4 rounded-[4px] inline-flex items-center justify-center text-[9px] font-bold tracking-tight leading-none shrink-0 select-none"
      >
        {letters}
      </span>
    );
  }
  switch (iconKey) {
    case 'git':
      return <FolderGit2 className={cls} />;
    case 'terminal':
      return <TerminalIcon className={cls} />;
    case 'code':
      return <Code2 className={cls} />;
    case 'cpu':
      return <Cpu className={cls} />;
    case 'globe':
      return <Globe className={cls} />;
    case 'circle':
      return <CircleDot className={cls} />;
    default:
      return <Folder className={cls} />;
  }
}

function getWorktreeParentDir(wtPath?: string): string {
  if (!wtPath) return 'Unknown location';
  const normalized = wtPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash <= 0) return normalized || 'Unknown location';
  return normalized.slice(0, lastSlash);
}

function isTakoManagedWorktree(wt: Worktree, wm?: WorktreeUIMeta, terminals: TerminalInfo[] = []): boolean {
  if (wt.is_main) return true;
  if (wt.is_managed) return true;
  if (wm?.managed) return true;
  const norm = wt.path.replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/.tako-worktrees/')) return true;
  if (terminals.some((t) => t.status === 'running' && pathsMatch(t.cwd, wt.path))) return true;
  return false;
}

/**
 * Exact Tako ImportedWorktreesVisibilityLine from src/renderer/src/components/sidebar/worktree-list/listing/ImportedWorktreesVisibilityLine.tsx
 */
const ImportedWorktreesVisibilityLine: React.FC<{
  repoDisplayName: string;
  hiddenWorktrees: Worktree[];
  onShow: () => void;
  onKeepHidden: () => void;
}> = ({ repoDisplayName, hiddenWorktrees, onShow, onKeepHidden }) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const [expandedGroupPaths, setExpandedGroupPaths] = useState<Record<string, boolean>>({});
  const hiddenCount = hiddenWorktrees.length;
  if (hiddenCount === 0) return null;

  const groupsMap = new Map<string, Worktree[]>();
  for (const wt of hiddenWorktrees) {
    const parent = getWorktreeParentDir(wt.path);
    const list = groupsMap.get(parent) ?? [];
    list.push(wt);
    groupsMap.set(parent, list);
  }
  const groups = Array.from(groupsMap.entries()).map(([path, items]) => ({ path, items }));
  const PREVIEW_LIMIT = 3;

  return (
    <section className="mx-1 my-0.5 ml-3 text-[#f0f0f0]">
      <div className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] leading-none text-[#acacac] hover:bg-[#353535] hover:text-[#f0f0f0] transition-colors">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          aria-expanded={isExpanded}
          title={
            isExpanded
              ? `Collapse hidden worktrees for ${repoDisplayName}`
              : `Expand hidden worktrees for ${repoDisplayName}`
          }
          aria-label={`${isExpanded ? 'Collapse' : 'Expand'} hidden worktrees for ${repoDisplayName}`}
          className="order-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[#acacac] hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <ChevronRight
            className={`w-3 h-3 transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''}`}
          />
        </button>
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          aria-expanded={isExpanded}
          className="order-1 min-w-0 truncate text-left cursor-pointer py-1"
        >
          {hiddenCount === 1
            ? t('sidebar.hidingDiscoveredWorktreesOne', 'Hiding {{count}} discovered worktree', {
                count: hiddenCount,
              })
            : t('sidebar.hidingDiscoveredWorktreesMany', 'Hiding {{count}} discovered worktrees', {
                count: hiddenCount,
              })}
        </button>
        <button
          type="button"
          onClick={onKeepHidden}
          title="Keep hidden - recover from the project menu"
          aria-label={`Keep discovered worktrees hidden for ${repoDisplayName}`}
          className="order-3 ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[#acacac] hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <X className="w-3 h-3" />
        </button>
      </div>

      {isExpanded && (
        <div className="ml-3.5 mt-0.5 grid gap-1 border-l border-white/[0.08] pb-1 pl-2.5">
          {groups.map((group) => {
            const isGroupExpanded = Boolean(expandedGroupPaths[group.path]);
            const shown = isGroupExpanded ? group.items : group.items.slice(0, PREVIEW_LIMIT);
            const remaining = group.items.length - PREVIEW_LIMIT;
            return (
              <div key={group.path} className="grid min-w-0 gap-0.5 rounded-md px-1 py-1">
                <div className="flex min-h-6 min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 break-all font-mono text-[10px] leading-4 text-[#acacac]">
                    {group.path}
                  </span>
                  <span className="shrink-0 rounded-full border border-white/[0.1] bg-white/[0.03] px-1.5 py-0.5 text-[10px] leading-none text-[#acacac] tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                <ul className="list-disc space-y-0.5 py-0.5 pl-4 pr-1 text-[11.5px] text-[#acacac] marker:text-[#737373]">
                  {shown.map((wt) => {
                    const label =
                      wt.branch && wt.branch !== 'HEAD' && wt.branch !== 'detached'
                        ? wt.branch
                        : repoDisplayName || wt.name;
                    return (
                      <li key={wt.path} className="min-h-5 min-w-0 py-0.5 pl-0">
                        <span className="block min-w-0 truncate font-medium text-[#b4b4bc]">
                          {label}
                        </span>
                      </li>
                    );
                  })}
                  {remaining > 0 && (
                    <li className="list-none pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedGroupPaths((prev) => ({
                            ...prev,
                            [group.path]: !prev[group.path],
                          }))
                        }
                        className="h-5 px-0 text-[11px] font-normal text-[#acacac] hover:text-[#e5e5e5] cursor-pointer"
                      >
                        {isGroupExpanded
                          ? t('sidebar.showFewer', 'Show fewer')
                          : t('sidebar.showMore', 'Show {{count}} more', { count: remaining })}
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            );
          })}

          <div className="grid gap-1.5 px-1 pb-1 pt-0.5">
            <p className="rounded-lg bg-white/[0.04] border border-white/[0.05] px-2.5 py-1.5 text-[10.5px] font-medium leading-4 text-[#d4d4d4]">
              {t('sidebar.changeFromProjectMenu', 'Change this later from the project menu.')}
            </p>
            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
              <button
                type="button"
                onClick={onKeepHidden}
                className="h-6 shrink-0 whitespace-nowrap rounded-lg border border-white/[0.12] bg-[#1f1f1f] hover:bg-white/[0.08] px-2.5 text-[11px] font-medium text-[#e5e5e5] transition-colors cursor-pointer"
              >
                {t('sidebar.keepHidden', 'Keep hidden')}
              </button>
              <button
                type="button"
                onClick={onShow}
                className="h-6 shrink-0 whitespace-nowrap rounded-lg border border-white/[0.12] bg-[#1f1f1f] hover:bg-white/[0.08] px-2.5 text-[11px] font-medium text-[#e5e5e5] transition-colors cursor-pointer"
              >
                {t('sidebar.showWorktree', 'Show worktree')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

interface WorkspaceTreePanelProps {
  navigationSection?: React.ReactNode;
  activityView?: boolean;
  onActivityViewChange?: (active: boolean) => void;
  botsSection?: React.ReactNode;
  hostPlatform?: string;
  projects: Project[];
  activeProjectId?: string;
  activeWorktreePath?: string;
  openTabIds: Set<string>;
  terminals: TerminalInfo[];
  hasNativePicker: boolean;
  onSelectWorktree: (projectId: string, worktreePath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickCreateWorkspace: (projectId: string) => Promise<void>;
  onQuickStartCodex: (projectId: string, cwd: string, branch?: string, accountId?: string) => void;
  onQuickStartShell: (projectId: string, cwd: string, branch?: string) => void;
  onAttachTerminal: (term: TerminalInfo) => void;
  onRequestResume?: (sessionId: string) => void;
  onKillTerminal: (id: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onNativePickFolder: () => Promise<void>;
  onOpenSettings: (tab?: 'general' | 'terminal' | 'accounts' | 'remote' | 'shortcuts' | 'daemon') => void;
}

type ActiveSubMenu = null | 'status' | 'open-in' | 'accounts' | 'copy' | 'parent' | 'group';
type WorkspaceMenuOrigin = 'workspace' | 'agent';
const WORKSPACE_CONTEXT_MENU_OPEN = 'tako:workspace-context-menu-open';

const ContextSubMenu: React.FC<{ className: string; children: React.ReactNode }> = ({
  className,
  children,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [offsetY, setOffsetY] = useState(0);
  const [offsetX, setOffsetX] = useState(0);

  // Position from the anchor row every render so the result never depends on a
  // previously applied offset or on where the parent menu was before it clamped.
  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = el?.parentElement;
    if (!el || !anchor) return;
    const topPad = 12;
    const bottomPad = 28;
    const sidePad = 10;
    const anchorTop = anchor.getBoundingClientRect().top;
    const height = el.offsetHeight;
    const limit = window.innerHeight - bottomPad;
    let next = 0;
    if (anchorTop + height > limit) {
      next = Math.max(topPad - anchorTop, limit - height - anchorTop);
      next = Math.min(0, Math.round(next));
    }
    setOffsetY((prev) => (prev === next ? prev : next));
    const bounds = anchor.getBoundingClientRect();
    const width = el.offsetWidth;
    let left = bounds.width + 4;
    if (bounds.left + left + width > window.innerWidth - sidePad) left = -width - 4;
    if (bounds.left + left < sidePad) {
      left = Math.max(sidePad, window.innerWidth - sidePad - width) - bounds.left;
    }
    setOffsetX((prev) => prev === left ? prev : left);
  });

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Workspace submenu"
      style={{ top: offsetY, left: offsetX }}
      className={`absolute max-w-[calc(100vw-20px)] max-h-[calc(100vh-40px)] overflow-y-auto rounded-[12px] tako-menu p-1.5 space-y-0.5 ${className}`}
    >
      {children}
    </div>
  );
};

const ProjectWorkspacesGroup: React.FC<{
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  hostPlatform?: string;
  project: Project;
  meta: ProjectUIMeta;
  onUpdateMeta: (patch: Partial<ProjectUIMeta>) => void;
  wtMetaMap: WorktreeUIMetaMap;
  onUpdateWtMeta: (wtPath: string, patch: Partial<WorktreeUIMeta>) => void;
  accounts: Account[];
  isActiveProject: boolean;
  activeWorktreePath?: string;
  filterQuery: string;
  terminals: TerminalInfo[];
  hideSleepingWorkspaces?: boolean;
  agentDisplayMode?: 'compact' | 'expanded' | 'hidden';
  showAgentModels?: boolean;
  onSelectWorktree: (projectId: string, wtPath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickCreateWorkspace: (projectId: string) => Promise<void>;
  onQuickStartCodex: (projectId: string, cwd: string, branch?: string, accountId?: string) => void;
  onQuickStartShell: (projectId: string, cwd: string, branch?: string) => void;
  onAttachTerminal: (term: TerminalInfo) => void;
  onRequestResume?: (sessionId: string) => void;
  onKillTerminal: (id: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onRemoveProject: (project: Project) => Promise<void>;
}> = ({
  expanded,
  onExpandedChange,
  hostPlatform,
  project,
  meta,
  onUpdateMeta,
  wtMetaMap,
  onUpdateWtMeta,
  accounts,
  isActiveProject,
  activeWorktreePath,
  filterQuery,
  terminals,
  hideSleepingWorkspaces = false,
  agentDisplayMode = 'compact',
  showAgentModels = true,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickCreateWorkspace,
  onQuickStartCodex,
  onQuickStartShell,
  onAttachTerminal,
  onRequestResume,
  onKillTerminal,
  onOpenProjectSettings,
  onRemoveProject,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const visible=useDocumentVisible();
  const projectElementRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const backgroundReady = useStartupBackground(true);
  useEffect(() => {
    const element = projectElementRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setNearViewport(true); return; }
    const observer = new IntersectionObserver(entries => setNearViewport(entries.some(entry=>entry.isIntersecting)), {rootMargin:'160px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [quickBusy, setQuickBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);

  // Worktree right-click context menu state
  const [wtMenu, setWtMenu] = useState<{ wt: Worktree; x: number; y: number; origin: WorkspaceMenuOrigin } | null>(null);
  const [subMenu, setSubMenu] = useState<ActiveSubMenu>(null);
  const [editModalWt, setEditModalWt] = useState<Worktree | null>(null);
  const [deleteModalWt, setDeleteModalWt] = useState<Worktree | null>(null);
  const [editName, setEditName] = useState('');
  const [editComment, setEditComment] = useState('');
  const [expandedAgentSummaryWTs, setExpandedAgentSummaryWTs] = useState<Record<string, boolean>>({});
  const wtMenuRef = useRef<HTMLDivElement | null>(null);
  const wtMenuTriggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const close = () => { setWtMenu(null); setMenuOpen(false); };
    window.addEventListener(WORKSPACE_CONTEXT_MENU_OPEN, close);
    return () => window.removeEventListener(WORKSPACE_CONTEXT_MENU_OPEN, close);
  }, []);

  const openWorkspaceMenu = (wt: Worktree, trigger: HTMLElement, point?: { x: number; y: number }) => {
    window.dispatchEvent(new Event(WORKSPACE_CONTEXT_MENU_OPEN));
    const row = trigger.closest<HTMLElement>('[data-workspace-agent-row]');
    const anchor = row || trigger.closest<HTMLElement>('[data-workspace-card]') || trigger;
    const bounds = anchor.getBoundingClientRect();
    wtMenuTriggerRef.current = anchor;
    setWtMenu({ wt, origin: row ? 'agent' : 'workspace', x: point && Number.isFinite(point.x) ? point.x - bounds.left : 0,
      y: point && Number.isFinite(point.y) ? point.y - bounds.top : bounds.height });
    setSubMenu(null);
  };

  useEffect(() => {
    if (!menuOpen) {
      setIconPickerOpen(false);
      return;
    }
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        (!menuBtnRef.current || !menuBtnRef.current.contains(target))
      ) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [menuOpen]);

  useEffect(() => {
    if (!wtMenu) {
      setSubMenu(null);
      return;
    }
    const onDocDown = (e: MouseEvent) => {
      if (wtMenuRef.current && !wtMenuRef.current.contains(e.target as Node)) {
        setWtMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (wtMenu.origin === 'workspace' && !wtMenu.wt.is_main) void handleRemoveWT(wtMenu.wt);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setWtMenu(null);
        wtMenuTriggerRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    const focusFrame = requestAnimationFrame(() => wtMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus());
    return () => {
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [wtMenu]);

  useLayoutEffect(() => {
    const menu = wtMenuRef.current;
    const anchor = wtMenuTriggerRef.current;
    if (!wtMenu || !menu || !anchor) return;
    // Orca anchors its trigger inside the card; keep the click in that local
    // coordinate system and flip above it when the menu cannot fit below.
    const update = () => {
      const bounds = anchor.getBoundingClientRect();
      const pad = 12;
      const bottom = window.innerHeight - 28;
      const height = menu.offsetHeight;
      const width = menu.offsetWidth;
      const pointX = bounds.left + wtMenu.x;
      const pointY = bounds.top + wtMenu.y;
      const preferredY = pointY + height <= bottom ? pointY : pointY - height;
      const x = Math.max(pad, Math.min(pointX, window.innerWidth - width - pad));
      const y = Math.max(pad, Math.min(preferredY, bottom - height));
      // Scroll positioning must not queue a render of the entire project tree.
      // Apply in the scroll event before paint, independently of React scheduling.
      const left = `${x}px`;
      const top = `${y}px`;
      if (menu.style.left !== left) menu.style.left = left;
      if (menu.style.top !== top) menu.style.top = top;
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    const observer = new ResizeObserver(update);
    observer.observe(menu);
    observer.observe(anchor);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  }, [wtMenu]);

  const wtQ = useQuery({
    queryKey: ['worktrees', project.id],
    queryFn: () => api.listWorktrees(project.id),
    staleTime: 15000,
    enabled: visible && expanded && (isActiveProject || (nearViewport && backgroundReady)),
  });

  // Share the single ['sessions', 'all'] cache across all project groups to eliminate N+1 requests
  const sessionsQ = useQuery({
    ...useSessionListOptions(),
    select: (res) => res.items.filter((s) => s.project_id === project.id),
  });
  const projectSessions = sessionsQ.data ?? [];

  const rawWorktrees = wtQ.data?.items ?? [];
  const hiddenWTPaths = meta.hiddenWorktreePaths ?? [];

  // Tako External / Discovered Worktree Visibility:
  // Secondary worktrees (!wt.is_main) that were not created inside Tako (/.tako-worktrees/)
  // and do not have an active running terminal in Tako are treated as discovered external worktrees
  // and hidden by default unless externalWorktreeVisibility === 'show' or meta.showHiddenWorktrees is true.
  const externalVisibility: 'hide' | 'show' =
    meta.externalWorktreeVisibility ?? (meta.showHiddenWorktrees ? 'show' : 'hide');

  const discoveredExternalWorktrees = rawWorktrees.filter((wt) => {
    if (wt.is_main) return false;
    const wm = wtMetaMap[normalizePathKey(wt.path)];
    return !isTakoManagedWorktree(wt, wm, terminals);
  });

  const hiddenExternalWorktrees =
    externalVisibility === 'hide' ? discoveredExternalWorktrees : [];

  const visibleWorktrees = (
    meta.showHiddenWorktrees
      ? rawWorktrees
      : rawWorktrees.filter((wt) => {
          if (wt.is_main) return true;
          if (hiddenWTPaths.some((hp) => pathsMatch(hp, wt.path))) return false;
          if (
            externalVisibility === 'hide' &&
            !isTakoManagedWorktree(wt, wtMetaMap[normalizePathKey(wt.path)], terminals)
          ) {
            return false;
          }
          return true;
        })
  ).filter((wt) => !hideSleepingWorkspaces || !wtMetaMap[normalizePathKey(wt.path)]?.sleeping);

  const q = filterQuery.trim().toLowerCase();
  const projectMatches = !q || project.name.toLowerCase().includes(q);
  const filteredWorktrees =
    !q || projectMatches
      ? visibleWorktrees
      : visibleWorktrees.filter(
          (wt) =>
            (wt.branch && wt.branch.toLowerCase().includes(q)) ||
            (wt.name && wt.name.toLowerCase().includes(q)),
        );

  // Sort pinned workspaces & main worktree first, then order nested children directly beneath their parent (cycle-safe).
  const baseSorted = [...filteredWorktrees].sort((a, b) => {
    const ma = wtMetaMap[normalizePathKey(a.path)] ?? {};
    const mb = wtMetaMap[normalizePathKey(b.path)] ?? {};
    const pinA = a.is_main || ma.pinned ? 1 : 0;
    const pinB = b.is_main || mb.pinned ? 1 : 0;
    return pinB - pinA;
  });

  const childrenByParentKey = new Map<string, Worktree[]>();
  const visiblePathKeys = new Set(baseSorted.map((w) => normalizePathKey(w.path)));
  const rootWorktrees: Worktree[] = [];
  for (const wt of baseSorted) {
    const pPath = wt.is_main ? undefined : wtMetaMap[normalizePathKey(wt.path)]?.parentPath;
    const pKey = pPath ? normalizePathKey(pPath) : '';
    if (pKey && pKey !== normalizePathKey(wt.path) && visiblePathKeys.has(pKey)) {
      const list = childrenByParentKey.get(pKey) ?? [];
      list.push(wt);
      childrenByParentKey.set(pKey, list);
    } else {
      rootWorktrees.push(wt);
    }
  }
  const worktrees: Worktree[] = [];
  const visitedKeys = new Set<string>();
  const appendTree = (wt: Worktree) => {
    const key = normalizePathKey(wt.path);
    if (visitedKeys.has(key)) return;
    visitedKeys.add(key);
    worktrees.push(wt);
    for (const child of childrenByParentKey.get(key) ?? []) {
      appendTree(child);
    }
  };
  for (const root of rootWorktrees) appendTree(root);
  for (const wt of baseSorted) appendTree(wt); // Fallback if any cycle existed in stored metadata

  if (q && !projectMatches && worktrees.length === 0) {
    return null;
  }

  const toggleHideWorktree = (wtPath: string) => {
    const exists = hiddenWTPaths.some((hp) => pathsMatch(hp, wtPath));
    const next = exists
      ? hiddenWTPaths.filter((hp) => !pathsMatch(hp, wtPath))
      : [...hiddenWTPaths, wtPath];
    onUpdateMeta({ hiddenWorktreePaths: next });
  };

  const handleSleepWorktree = async (wt: Worktree) => {
    if (wtMetaMap[normalizePathKey(wt.path)]?.sleeping) {
      onUpdateWtMeta(wt.path, { sleeping: false });
      setWtMenu(null);
      return;
    }
    const wtRunning = terminals.filter((t) => t.status === 'running' && pathsMatch(t.cwd, wt.path));
    for (const t of wtRunning) {
      onKillTerminal(t.id);
    }
    onUpdateWtMeta(wt.path, { sleeping: true });
    setWtMenu(null);
  };

  const finishWorktreeDeleted = (wt: Worktree) => {
    // Detach any child worktrees that were nested under the deleted worktree, and remove stale metadata for the deleted worktree.
    const deletedKey = normalizePathKey(wt.path);
    const curMeta = loadWorktreeMetaMap();
    let metaChanged = false;
    const nextMeta: WorktreeUIMetaMap = { ...curMeta };
    if (deletedKey && nextMeta[deletedKey]) {
      delete nextMeta[deletedKey];
      metaChanged = true;
    }
    for (const other of rawWorktrees) {
      const otherKey = normalizePathKey(other.path);
      const pPath = nextMeta[otherKey]?.parentPath;
      if (pPath && pathsMatch(pPath, wt.path)) {
        nextMeta[otherKey] = { ...nextMeta[otherKey], parentPath: undefined };
        metaChanged = true;
      }
    }
    if (metaChanged) {
      saveWorktreeMetaMap(nextMeta);
    }
    qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
    qc.invalidateQueries({ queryKey: ['branches', project.id] });
    qc.invalidateQueries({ queryKey: ['terminals'] });
    if (pathsMatch(activeWorktreePath, wt.path)) {
      onSelectWorktree(project.id, project.display_path, project.git_branch);
    }
  };

  const handleRemoveWT = async (wt: Worktree) => {
    setWtMenu(null);
    if (wt.is_main) return;
    const wtRunning = terminals.filter((term) => term.status === 'running' && pathsMatch(term.cwd, wt.path));
    // Fast path: if user enabled "Don't ask again for clean worktrees" and this worktree is clean & idle.
    if (wt.dirty_count === 0 && wtRunning.length === 0 && shouldSkipCleanWorktreeDeleteConfirm()) {
      try {
        const result = await api.removeWorktree(project.id, wt.path, false);
        finishWorktreeDeleted(wt);
        if (result.preserved_branch) {
          void showAlert({ title: t('worktree.commitsPreserved', 'Commits preserved'), description: result.preserved_branch.branch });
        }
        return;
      } catch {
        // Fall through to full DeleteWorktreeDialog so user can inspect error / force delete.
      }
    }
    setDeleteModalWt(wt);
  };

  const openEditDetails = (wt: Worktree) => {
    const wm = wtMetaMap[normalizePathKey(wt.path)] ?? {};
    setEditName(wm.displayName || (wt.is_main ? project.name || wt.name || wt.branch || 'main' : wt.name || wt.branch));
    setEditComment(wm.comment || '');
    setEditModalWt(wt);
    setWtMenu(null);
  };

  const codexAccounts = accounts.filter((a) => a.provider === 'codex');
  const agyAccounts = accounts.filter((a) => a.provider === 'antigravity');

  return (
    <div ref={projectElementRef} className="workspace-project space-y-1 relative">
      {/* Tako-Style Project Section Header */}
      <div
        data-project-header="true"
        onClick={() => onExpandedChange(!expanded)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenuOpen((v) => !v);
        }}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={project.name}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onExpandedChange(!expanded); }
        }}
        className="group flex h-7 items-center justify-between gap-1.5 pl-[10px] pr-2 rounded-md cursor-grab active:cursor-grabbing text-[#f0f0f0] hover:bg-white/[0.05]"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            data-project-drag-handle="true"
            aria-label={t('sidebar.reorderProject', 'Drag to reorder project')}
            title={t('sidebar.reorderProject', 'Drag to reorder project')}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
            className="flex shrink-0 touch-none select-none items-center justify-center rounded-sm active:bg-white/[0.08] md:hidden"
          >
            {renderProjectIcon(meta.icon, isActiveProject, project.name, meta.customIcon)}
          </button>
          <span className="hidden shrink-0 md:inline-flex">
            {renderProjectIcon(meta.icon, isActiveProject, project.name, meta.customIcon)}
          </span>
          <span className="font-semibold leading-4 truncate text-[13px] text-[#f0f0f0]">
            {project.name}
          </span>
          {discoveredExternalWorktrees.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (meta.externalWorktreePromptDismissed) {
                  onUpdateMeta({ externalWorktreePromptDismissed: false });
                } else {
                  const nextShow = externalVisibility === 'hide';
                  onUpdateMeta({
                    externalWorktreeVisibility: nextShow ? 'show' : 'hide',
                    showHiddenWorktrees: nextShow,
                  });
                }
              }}
              title={`${discoveredExternalWorktrees.length} discovered worktrees (${externalVisibility === 'hide' ? 'hidden' : 'shown'})`}
              className="hidden group-hover:inline-flex group-focus-within:inline-flex shrink-0 items-center text-[#acacac] hover:text-[#e5e5e5] cursor-pointer"
            >
              <GitFork className="w-3 h-3" />
            </button>
          )}
          {meta.hidden && (
            <span className="text-[9px] px-1 rounded bg-white/[0.06] text-[#acacac]">hidden</span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <span className="p-0.5 text-[#737373] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:text-[#c4c4c4]">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>

          <button
            ref={menuBtnRef}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
            title="Project Options"
            className={`p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] transition-opacity cursor-pointer ${
              menuOpen ? 'opacity-100 bg-white/[0.08] text-[#f0f0f0]' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          <button {...onCodeIntent(loadCreateWorktreeModal)}
            onClick={async (e) => {
              e.stopPropagation();
              if (e.shiftKey) {
                setQuickBusy(true);
                try {
                  await onQuickCreateWorkspace(project.id);
                } finally {
                  setQuickBusy(false);
                }
              } else {
                onRequestCreateWorktree(project.id);
              }
            }}
            disabled={quickBusy}
            title={t('sidebar.newWorkspaceTooltip', 'New Workspace in this Project (Shift+Click for 1-click quick create with Codex)')}
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] transition-opacity cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Project Header Dropdown Menu */}
      {menuOpen && (
        <div
          ref={menuRef}
          onClick={(e) => e.stopPropagation()}
          className="absolute left-2 right-2 top-8 z-40 rounded-[12px] tako-menu p-1.5 text-xs text-[#e5e5e5] space-y-0.5"
        >
          <button
            onClick={() => {
              setMenuOpen(false);
              onOpenProjectSettings(project.id);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#a3a3a3]" />
            <span>Project Settings</span>
          </button>

          <div>
            <button
              onClick={() => setIconPickerOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Shapes className="w-3.5 h-3.5 text-[#a3a3a3]" />
                <span>Change Project Icon</span>
              </span>
              <ChevronRight className={`w-3 h-3 text-[#737373] transition-transform ${iconPickerOpen ? 'rotate-90' : ''}`} />
            </button>
            {iconPickerOpen && (
              <div className="grid grid-cols-4 gap-1 px-2 py-1.5 mt-0.5 rounded-lg bg-[#141414] border border-white/[0.06]">
                {PROJECT_ICON_ORDER.map((ic) => (
                  <button
                    key={ic.key}
                    onClick={() => {
                      onUpdateMeta({ icon: ic.key, customIcon: undefined });
                      setMenuOpen(false);
                    }}
                    title={ic.label}
                    className={`p-1.5 rounded-md flex items-center justify-center hover:bg-white/[0.1] cursor-pointer ${
                      (meta.icon || 'monogram') === ic.key ? 'bg-white/[0.12] text-white' : 'text-[#acacac]'
                    }`}
                  >
                    {renderProjectIcon(ic.key, (meta.icon || 'monogram') === ic.key, project.name)}
                  </button>
                ))}
                <label className="col-span-4 mt-1 flex items-center gap-2 border-t border-white/10 pt-2 text-[11px]">Emoji<input aria-label="Project emoji" className="min-w-0 flex-1 rounded border border-white/10 bg-[#262626] px-2 py-1 text-sm" maxLength={16} defaultValue={meta.customIcon?.startsWith('data:') ? '' : meta.customIcon || ''} onChange={(e) => onUpdateMeta({ customIcon: e.target.value.trim() || undefined })} /></label>
                <label className="col-span-4 cursor-pointer rounded-md px-2 py-1 text-[11px] text-[#acacac] hover:bg-white/10">Upload project icon<input aria-label="Upload project icon" type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => {
                  const file=e.target.files?.[0];if(!file)return;
                  if(file.size>128*1024||!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type)){void showAlert({title:'Choose a smaller image',description:'Use PNG, JPEG, WebP or GIF up to 128 KB.'});return;}
                  const reader=new FileReader();reader.onload=()=>{if(typeof reader.result==='string'){onUpdateMeta({customIcon:reader.result});setMenuOpen(false);}};reader.readAsDataURL(file);
                }} /></label>
              </div>
            )}
          </div>

          <button
            onClick={() => {
              const nextShow = externalVisibility === 'hide';
              onUpdateMeta({
                externalWorktreeVisibility: nextShow ? 'show' : 'hide',
                externalWorktreePromptDismissed: false,
                showHiddenWorktrees: nextShow,
              });
              setMenuOpen(false);
            }}
            className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <Eye className="w-3.5 h-3.5 text-[#a3a3a3]" />
              <span>
                {externalVisibility === 'show' || meta.showHiddenWorktrees
                  ? 'Hide non-Tako worktrees'
                  : 'Show hidden worktrees'}
              </span>
            </span>
            {hiddenExternalWorktrees.length + hiddenWTPaths.length > 0 && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/[0.07] text-[#a3a3a3] font-mono">
                {hiddenExternalWorktrees.length + hiddenWTPaths.length}
              </span>
            )}
          </button>

          <button
            onClick={async () => {
              setMenuOpen(false);
              const nextGroup = await showPrompt({
                title: t('sidebar.projectGroupTitle', 'Project Group'),
                description: t('sidebar.projectGroupDesc', 'Enter a group name for project "{{name}}" (leave blank to ungroup):', { name: project.name }),
                defaultValue: meta.group || '',
                placeholder: t('sidebar.projectGroupPlaceholder', 'e.g. Core, Client, Experiments...'),
                confirmLabel: t('sidebar.saveGroup', 'Save Group'),
                allowEmpty: true,
              });
              if (nextGroup !== null) {
                onUpdateMeta({ group: nextGroup.trim() || undefined });
              }
            }}
            className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <FolderPlus className="w-3.5 h-3.5 text-[#a3a3a3]" />
              <span>New group from project</span>
            </span>
            {meta.group && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/[0.06] text-[#9e9e9e] truncate max-w-20">
                {meta.group}
              </span>
            )}
          </button>

          <div className="my-1 border-t border-white/[0.07]" />

          <button
            onClick={() => {
              onUpdateMeta({ hidden: !meta.hidden });
              setMenuOpen(false);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5 text-[#a3a3a3]" />
            <span>{meta.hidden ? 'Unhide in Sidebar' : 'Hide from Sidebar'}</span>
          </button>

          <button
            onClick={async () => {
              setMenuOpen(false);
              await onRemoveProject(project);
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-red-500/15 text-red-400 text-left cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-red-400" />
            <span>Remove Project</span>
          </button>
        </div>
      )}

      {/* Workspace Cards */}
      {expanded && (
        <div className="space-y-0.5">
          {hiddenExternalWorktrees.length > 0 && !meta.externalWorktreePromptDismissed && (
            <ImportedWorktreesVisibilityLine
              repoDisplayName={project.name}
              hiddenWorktrees={hiddenExternalWorktrees}
              onShow={() =>
                onUpdateMeta({
                  externalWorktreeVisibility: 'show',
                  showHiddenWorktrees: true,
                })
              }
              onKeepHidden={() =>
                onUpdateMeta({
                  externalWorktreeVisibility: 'hide',
                  externalWorktreePromptDismissed: true,
                })
              }
            />
          )}
          {worktrees.map((wt) => {
            const wtKey = normalizePathKey(wt.path);
            const wm = wtMetaMap[wtKey] ?? {};
            const isSelected =
              isActiveProject &&
              (pathsMatch(wt.path, activeWorktreePath) || (!activeWorktreePath && wt.is_main));
            const isHiddenWT = hiddenWTPaths.some((hp) => pathsMatch(hp, wt.path));
            const wtTerminals = terminals.filter((t) => pathsMatch(t.cwd, wt.path));
            const runningTerms = wtTerminals.filter((t) => t.status === 'running');
            const wtSessions = projectSessions.filter(
              (s) => (s.raw_cwd && pathsMatch(s.raw_cwd, wt.path)) || (wt.is_main && !s.raw_cwd),
            );

            // Build unified list of agent rows for this workspace (live agent terminals + recent indexed sessions)
            type AgentRowItem = {
              id: string;
              provider: 'codex' | 'antigravity' | 'shell';
              state: AgentDotState;
              title: string;
              model: string;
              time: string;
              terminal?: TerminalInfo;
              sessionId?: string;
            };
            const agentRows: AgentRowItem[] = [];
            const usedSessionIds = new Set<string>();

            for (const term of runningTerms) {
              const provider = resolveTerminalProvider(term, accounts) || 'shell';
              const customAgent = loadSettings().customAgents.find((agent) => agent.command.trim() === (term.command || '').trim());
              if (provider === 'shell' && !customAgent) continue;
              const matchedSession = terminalActivitySession(term, wtSessions, accounts);
              if (matchedSession) {
                usedSessionIds.add(matchedSession.id);
              }

              const dotState: AgentDotState = provider === 'shell' ? 'idle' : resolveEffectiveAgentState(term);

              agentRows.push({
                id: term.id,
                provider,
                state: dotState,
                title: resolveTerminalDisplayTitle(term.title, matchedSession?.title),
                model: matchedSession?.model || '',
                time: formatShortTimeAgo(
                  term.last_active_at || term.created_at || matchedSession?.last_active_at,
                ),
                terminal: term,
                sessionId: matchedSession?.id,
              });
            }

            // Include all recent indexed sessions for this workspace (no arbitrary cap)
            for (const sess of wtSessions) {
              if (usedSessionIds.has(sess.id)) continue;
              const provider: 'codex' | 'antigravity' =
                sess.provider === 'antigravity' ? 'antigravity' : 'codex';
              agentRows.push({
                id: sess.id,
                provider,
                state: 'done',
                title: sess.title,
                model: sess.model || '',
                time: formatShortTimeAgo(sess.last_active_at),
                sessionId: sess.id,
              });
            }

            // Compute rolled-up WorktreeStatus for the 16x16 Workspace Status Lane (in front of workspace name).
            // Matches Orca's rankWorktreeStatus (worktree-status-rollup.ts) 1:1:
            // ONLY live agent status verdicts drive the workspace dot — shell exit codes and historical sessions
            // never turn a workspace red or green.
            const liveAgentStates = agentRows
              .filter((r) => Boolean(r.terminal) && r.provider !== 'shell')
              .map((r) => r.state);
            const hasPermission = liveAgentStates.includes('permission');
            const hasFailed = liveAgentStates.includes('failed');
            const hasWorking = liveAgentStates.includes('working');
            const hasMonitoring = liveAgentStates.includes('monitoring');
            const hasUnconfirmed = liveAgentStates.includes('unconfirmed');
            const hasInterrupted = liveAgentStates.includes('interrupted');
            const hasLiveDone = liveAgentStates.includes('done');
            const worktreeActivityStatus: WorktreeActivityStatus = hasPermission
              ? 'permission'
              : hasFailed
                ? 'failed'
                : hasWorking
                  ? 'working'
                  : hasMonitoring
                    ? 'monitoring'
                    : hasUnconfirmed
                      ? 'unconfirmed'
                      : hasInterrupted
                        ? 'interrupted'
                        : hasLiveDone
                          ? 'done'
                          : runningTerms.length > 0
                            ? 'active'
                            : 'inactive';

            const statusDef = WORKSPACE_STATUS_OPTIONS.find((s) => s.key === (wm.status || ''));
            const cardTitle =
              wm.displayName || (wt.is_main ? project.name || wt.name || wt.branch || 'main' : wt.name || wt.branch);
            const hasNestedParent =
              !wt.is_main &&
              Boolean(wm.parentPath) &&
              worktrees.some((other) => other.path !== wt.path && pathsMatch(other.path, wm.parentPath!));
            const isPinned = Boolean(wm.pinned);
            const summaryExpanded = Boolean(expandedAgentSummaryWTs[wtKey]);

            // Group agentRows by state for CompactAgentSummaryButton pill (Orca attention rank order)
            const stateOrder: AgentDotState[] = [
              'permission',
              'failed',
              'unconfirmed',
              'working',
              'monitoring',
              'interrupted',
              'idle',
              'done',
            ];
            const summaryGroups = stateOrder
              .map((st) => ({
                state: st,
                items: agentRows.filter((r) => r.state === st),
              }))
              .filter((g) => g.items.length > 0);

            const renderProviderGlyph = (p: 'codex' | 'antigravity' | 'shell') =>
              p === 'codex' ? (
                <OpenAIIcon className="w-[13px] h-[13px] text-[#d4d4d4] shrink-0" />
              ) : p === 'antigravity' ? (
                <AntigravityIcon className="w-[13px] h-[13px] shrink-0" />
              ) : (
                <TerminalIcon className="w-[13px] h-[13px] text-[#acacac] shrink-0" />
              );

            const renderSingleAgentRow = (row: AgentRowItem) => (
              <div
                key={row.id}
                data-workspace-agent-row={row.id}
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  if (wm.unread) onUpdateWtMeta(wt.path, { unread: false });
                  if (wm.sleeping) onUpdateWtMeta(wt.path, { sleeping: false });
                  onSelectWorktree(project.id, wt.path, wt.branch);
                  if (row.terminal) {
                    onAttachTerminal(row.terminal);
                  } else if (row.sessionId && onRequestResume) {
                    onRequestResume(row.sessionId);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault();
                    e.stopPropagation();
                    openWorkspaceMenu(wt, e.currentTarget);
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectWorktree(project.id, wt.path, wt.branch);
                    if (row.terminal) onAttachTerminal(row.terminal);
                    else if (row.sessionId && onRequestResume) onRequestResume(row.sessionId);
                  }
                }}
                className="flex h-6 items-center justify-between gap-1 px-1 rounded-sm hover:bg-white/[0.06] text-[11px] leading-none cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-1 min-w-0 flex-1">
                  <AgentStateDot state={row.state} size="sm" />
                  {renderProviderGlyph(row.provider)}
                  <span
                    title={row.title}
                    className={`truncate ${
                      wm.unread ? 'font-semibold text-[#f0f0f0]' : 'font-normal text-[#c4c4cc]'
                    }`}
                  >
                    {row.title}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {showAgentModels && row.model && (
                    <span
                      title={row.model}
                      className="font-mono text-[10px] text-[#808080] truncate max-w-20"
                    >
                      {row.model}
                    </span>
                  )}
                  {row.time && (
                    <span className="text-[10px] text-[#808080] tabular-nums">{row.time}</span>
                  )}
                </div>
              </div>
            );

            return (
              <div
                key={wt.path}
                data-workspace-card={wt.path}
                tabIndex={0}
                data-active-workspace={isSelected ? 'true' : undefined}
                onClick={() => {
                  if (wm.unread) onUpdateWtMeta(wt.path, { unread: false });
                  if (wm.sleeping) onUpdateWtMeta(wt.path, { sleeping: false });
                  onSelectWorktree(project.id, wt.path, wt.branch);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openWorkspaceMenu(wt, e.target as HTMLElement, { x: e.clientX, y: e.clientY });
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault();
                    e.stopPropagation();
                    openWorkspaceMenu(wt, e.currentTarget);
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectWorktree(project.id, wt.path, wt.branch);
                  }
                }}
                className={`workspace-card group relative ml-1 flex flex-col gap-0.5 pl-2.5 pr-1.5 pt-[5px] pb-[6px] rounded-lg cursor-pointer transition-opacity duration-200 border ${
                  hasNestedParent ? 'ml-4 border-l-2 border-l-white/[0.16]' : ''
                } ${
                  isSelected
                    ? 'bg-white/[0.1] border-white/[0.2] text-[#f0f0f0]'
                    : 'bg-transparent border-transparent text-[#acacac] hover:bg-[#353535] hover:text-[#f0f0f0]'
                } ${isHiddenWT || wm.sleeping ? 'opacity-60' : ''}`}
              >
                {/* Line 1: Exact Tako WorktreeCardStatusSlot + Workspace Name + Badges + Hover Actions */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {/* 16x16 Tako Status Lane Button: FilledBell when unread, outline Bell on hover to toggle unread, StatusIndicator otherwise */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateWtMeta(wt.path, { unread: !wm.unread });
                      }}
                      title={wm.unread ? 'Mark as read' : 'Mark as unread'}
                      className="group/unread relative flex w-4 h-4 shrink-0 items-center justify-center rounded hover:bg-white/[0.08] cursor-pointer"
                    >
                      {wm.unread ? (
                        <FilledBellIcon className="w-[13px] h-[13px] text-blue-400 drop-shadow-sm" />
                      ) : wm.sleeping ? (
                        <>
                          <Moon className="w-3 h-3 text-[#737373] transition-opacity group-hover/unread:opacity-0" />
                          <Bell className="absolute w-3 h-3 text-[#acacac]/60 opacity-0 transition-opacity group-hover/unread:opacity-100" />
                        </>
                      ) : (
                        <>
                          <span className="inline-flex transition-opacity group-hover/unread:opacity-0">
                            <WorkspaceStatusIndicator status={worktreeActivityStatus} />
                          </span>
                          <Bell className="absolute w-3 h-3 text-[#acacac]/60 opacity-0 transition-opacity group-hover/unread:opacity-100" />
                        </>
                      )}
                    </button>

                    <span
                      className={`truncate text-[13px] leading-tight ${
                        isSelected || wm.unread
                          ? 'font-semibold text-[#f0f0f0]'
                          : 'font-medium text-[#d4d4d4] group-hover:text-[#f0f0f0]'
                      }`}
                    >
                      {cardTitle}
                    </span>
                    {wt.is_main && (
                      <span className="shrink-0 border border-white/[0.15] text-[10px] leading-[14px] px-1 rounded-sm bg-white/[0.05] text-[#acacac] font-normal">
                        primary
                      </span>
                    )}
                    {wm.status && statusDef && (
                      <span
                        title={`Board Status: ${statusDef.label}`}
                        className={`inline-flex items-center gap-1 text-[9.5px] px-1.5 py-0.2 rounded bg-white/[0.05] ${statusDef.toneClass}`}
                      >
                        {statusDef.renderIcon('w-3 h-3')}
                        <span>{statusDef.label}</span>
                      </span>
                    )}
                    {wm.muted && <BellOff className="w-2.5 h-2.5 text-[#737373] shrink-0" />}
                    {wt.dirty_count > 0 && (
                      <span
                        title={`${wt.dirty_count} uncommitted changes`}
                        className="text-[10px] px-1 py-0 rounded bg-white/[0.05] text-[#a3a3a3] font-mono"
                      >
                        •{wt.dirty_count}
                      </span>
                    )}
                  </div>

                  {/* Subtle Hover Action Buttons */}
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickStartCodex(project.id, wt.path, wt.branch);
                      }}
                      title="Start Codex CLI in this workspace"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/[0.08] text-[#9e9e9e] hover:text-[#f0f0f0] transition-opacity cursor-pointer"
                    >
                      <OpenAIIcon className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickStartShell(project.id, wt.path, wt.branch);
                      }}
                      title="Open Shell tab in this workspace"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/[0.08] text-[#9e9e9e] hover:text-[#f0f0f0] transition-opacity cursor-pointer"
                    >
                      <TerminalIcon className="w-3 h-3" />
                    </button>
                    {isPinned ? (
                      <Pin
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateWtMeta(wt.path, { pinned: false });
                        }}
                        className="w-3 h-3 text-[#737373] ml-0.5 rotate-45"
                      />
                    ) : !wt.is_main ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRemoveWT(wt);
                        }}
                        title="Delete Worktree"
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/[0.08] text-[#7c7c82] hover:text-red-400 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Line 2: Git Branch Subtitle */}
                <div className="flex items-center justify-between gap-2 pl-[18px] text-[11px] leading-4 text-[#acacac]">
                  <span className="truncate">
                    {wm.comment ? `${wt.branch || 'main'} · ${wm.comment}` : wt.branch || 'main'}
                  </span>
                </div>

                {/* Line 3: CompactAgentRow (1 agent) or CompactAgentSummaryButton Pill (2+ agents) */}
                {agentDisplayMode !== 'hidden' && agentRows.length === 1 && (
                  <div className="pl-[18px] pt-0.5">{renderSingleAgentRow(agentRows[0])}</div>
                )}

                {agentDisplayMode === 'expanded' && agentRows.length > 1 && (
                  <div className="pl-[18px] pt-0.5 flex flex-col gap-0.5">
                    {agentRows.map((row) => renderSingleAgentRow(row))}
                  </div>
                )}

                {agentDisplayMode === 'compact' && agentRows.length > 1 && (
                  <div
                    className="pl-[18px] pt-0.5 flex flex-col gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setExpandedAgentSummaryWTs((prev) => ({
                          ...prev,
                          [wtKey]: !prev[wtKey],
                        }));
                      }}
                      aria-label={`${agentRows.length} agents`}
                      aria-expanded={summaryExpanded}
                      className={`flex h-6 w-full min-w-0 items-center justify-between gap-1 rounded-sm px-1 text-left text-[11px] leading-none text-[#acacac] hover:bg-white/[0.035] transition-colors cursor-pointer ${
                        summaryExpanded
                          ? 'bg-transparent'
                          : 'border border-white/[0.07] bg-[#353535]/35'
                      }`}
                    >
                      {summaryExpanded ? (
                        <span className="min-w-0 flex-1 truncate px-1 font-medium text-[#acacac]">
                          {agentRows.length} agents
                        </span>
                      ) : (
                        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
                          {summaryGroups.map((grp) => (
                            <span
                              key={grp.state}
                              className="inline-flex min-w-0 shrink-0 items-center gap-0.5 rounded-sm bg-[#2a2a2a]/70 px-1 py-0.5"
                            >
                              <AgentStateDot state={grp.state} size="sm" />
                              <span className="inline-flex items-center -space-x-0.5">
                                {grp.items.slice(0, 3).map((item) => (
                                  <span key={item.id} className="inline-flex">
                                    {renderProviderGlyph(item.provider)}
                                  </span>
                                ))}
                              </span>
                              {grp.items.length > 3 && (
                                <span className="text-[10px] tabular-nums text-[#808080]">
                                  +{grp.items.length - 3}
                                </span>
                              )}
                            </span>
                          ))}
                        </span>
                      )}
                      <ChevronDown
                        className={`w-3 h-3 shrink-0 text-[#808080] transition-transform duration-150 ${
                          !summaryExpanded ? '-rotate-90' : ''
                        }`}
                      />
                    </button>

                    {summaryExpanded && (
                      <div className="flex flex-col gap-0.5 pl-1 pt-0.5">
                        {agentRows.map((row) => renderSingleAgentRow(row))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Agent rows share workspace actions, but never offer workspace/project deletion. */}
      {wtMenu && (
        <div
          ref={wtMenuRef}
          role="menu"
          aria-label={wtMenu.origin === 'agent' ? 'Workspace actions from agent' : 'Workspace actions'}
          data-workspace-menu-origin={wtMenu.origin}
          style={{ top: 0, left: 0, maxHeight: 'calc(100dvh - 40px)' }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
            const menu = (e.target as HTMLElement).closest('[role="menu"]');
            if (!menu) return;
            const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
              .filter((item) => item.closest('[role="menu"]') === menu);
            if (!items.length) return;
            e.preventDefault();
            e.stopPropagation();
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const index = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
              : (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[index].focus();
          }}
          className="fixed z-50 w-60 rounded-[12px] tako-menu p-1.5 text-[13px] text-[#e5e5e5] space-y-0.5 select-none"
        >
          {(() => {
            const targetWt = wtMenu.wt;
            const wm = wtMetaMap[normalizePathKey(targetWt.path)] ?? {};
            return (
              <>
                {/* Group 1: Sleep, Mark Unread, Mute Notifications, Delete Worktree, Remove Project */}
                <button role="menuitem"
                  onClick={() => handleSleepWorktree(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Moon className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{wm.sleeping ? 'Wake Workspace' : 'Sleep'}</span>
                </button>

                <button role="menuitem"
                  onClick={() => {
                    onUpdateWtMeta(targetWt.path, { unread: !wm.unread });
                    setWtMenu(null);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{wm.unread ? 'Mark Read' : 'Mark Unread'}</span>
                </button>

                <button role="menuitem"
                  onClick={() => {
                    onUpdateWtMeta(targetWt.path, { muted: !wm.muted });
                    setWtMenu(null);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <BellOff className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{wm.muted ? 'Unmute Notifications' : 'Mute Notifications'}</span>
                </button>

                {wtMenu.origin === 'workspace' && <>
                <button role="menuitem"
                  disabled={targetWt.is_main}
                  title={targetWt.is_main ? "Primary worktree cannot be deleted. Remove the project instead." : undefined}
                  onClick={() => void handleRemoveWT(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-red-500/15 disabled:opacity-35 disabled:hover:bg-transparent text-red-400 text-left cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-400" />
                  <span>Delete Worktree</span>
                  {!targetWt.is_main && <span className="ml-auto text-[10px] text-[#737373]">
                    {/Mac/i.test(navigator.platform) ? '⌘⇧⌫' : 'Ctrl+⇧+⌫'}
                  </span>}
                </button>

                {targetWt.is_main && <button role="menuitem"
                  onClick={async () => {
                    setWtMenu(null);
                    await onRemoveProject(project);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-red-500/15 text-red-400 text-left cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-400" />
                  <span>Remove Project from Tako</span>
                </button>}

                <div role="separator" className="my-1 border-t border-white/[0.07]" />
                </>}

                {/* Group 2: Edit Details..., Pin, Move to Status > */}
                <button role="menuitem"
                  onClick={() => openEditDetails(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>Edit Details…</span>
                </button>

                <button role="menuitem"
                  onClick={() => {
                    onUpdateWtMeta(targetWt.path, { pinned: !wm.pinned });
                    setWtMenu(null);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Pin className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{wm.pinned ? 'Unpin' : 'Pin'}</span>
                </button>

                {/* Submenu: Move to Status > */}
                <div className="relative" onMouseEnter={() => setSubMenu('status')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('status')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Kanban className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Move to Status</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'status' && (
                    <ContextSubMenu className="w-44">
                      {WORKSPACE_STATUS_OPTIONS.map((st) => (
                        <button role="menuitem"
                          key={st.label}
                          onClick={() => {
                            onUpdateWtMeta(targetWt.path, { status: st.key });
                            setWtMenu(null);
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <span className={st.toneClass}>{st.renderIcon('w-3.5 h-3.5')}</span>
                            <span>{st.label}</span>
                          </span>
                          {(wm.status || '') === st.key && <Check className="w-3 h-3 text-[#f0f0f0]" />}
                        </button>
                      ))}
                    </ContextSubMenu>
                  )}
                </div>

                <div role="separator" className="my-1 border-t border-white/[0.07]" />

                {/* Group 3: Hand to bot… (not available yet) */}
                <button role="menuitem"
                  onClick={() => {
                    setWtMenu(null);
                    void showAlert({
                      title: t('workspace.handToBotTitle', 'Hand to bot'),
                      description: t('workspace.handToBotComingSoon', 'This feature is under development.'),
                    });
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Bot className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{t('workspace.handToBot', 'Hand to bot…')}</span>
                </button>

                <div role="separator" className="my-1 border-t border-white/[0.07]" />

                {/* Group 4: Open in >, Agent accounts >, Copy >, Parent & Children >, Project Group > */}
                {/* Submenu: Open in > */}
                <div className="relative" onMouseEnter={() => setSubMenu('open-in')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('open-in')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <FolderOpen className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Open in</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'open-in' && (
                    <ContextSubMenu className="w-48">
                      {(
                        [
                          { app: 'explorer', label: 'File Explorer' },
                          { app: 'terminal', label: hostPlatform === 'windows' ? 'Windows Terminal' : 'Terminal' },
                          { app: 'vscode', label: 'VS Code' },
                          { app: 'cursor', label: 'Cursor' },
                          { app: 'powershell', label: 'External PowerShell' },
                        ] as const
                      ).filter((item) => item.app !== 'powershell' || hostPlatform === 'windows').map((item) => (
                        <button role="menuitem"
                          key={item.app}
                          onClick={() => {
                            setWtMenu(null);
                            void api.openExternalTerminal(
                              targetWt.path,
                              undefined,
                              item.app,
                            ).catch((err) => showAlert({ title: 'Could not open application', description: err instanceof Error ? err.message : String(err) }));
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </ContextSubMenu>
                  )}
                </div>

                {/* Submenu: Agent accounts > */}
                <div className="relative" onMouseEnter={() => setSubMenu('accounts')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('accounts')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Users className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Agent accounts</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'accounts' && (
                    <ContextSubMenu className="w-60">
                      <div className="px-2 py-1 text-[10px] uppercase text-[#737373] flex items-center gap-1.5">
                        <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                        <span>Codex Account for Workspace</span>
                      </div>
                      <button role="menuitem"
                        onClick={() => {
                          onUpdateWtMeta(targetWt.path, { accountId: undefined });
                          setWtMenu(null);
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                      >
                        <span>Project / Global Default</span>
                        {!wm.accountId && <Check className="w-3 h-3 text-[#f0f0f0]" />}
                      </button>
                      {codexAccounts.map((acc) => (
                        <button role="menuitem"
                          key={acc.id}
                          onClick={() => {
                            onUpdateWtMeta(targetWt.path, { accountId: acc.id });
                            setWtMenu(null);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[#f0f0f0]">{acc.display_name}</div>
                            {(() => {
                              const sameEmail =
                                !!acc.email &&
                                acc.display_name.trim().toLowerCase() === acc.email.trim().toLowerCase();
                              const sub = sameEmail
                                ? acc.plan_label || ''
                                : [acc.email, acc.plan_label].filter(Boolean).join(' · ');
                              return sub ? <div className="text-[10px] text-[#acacac] truncate">{sub}</div> : null;
                            })()}
                          </div>
                          {wm.accountId === acc.id && <Check className="w-3 h-3 text-[#f0f0f0] shrink-0" />}
                        </button>
                      ))}
                      {agyAccounts.length > 0 && (
                        <>
                          <div role="separator" className="my-1 border-t border-white/[0.07]" />
                          <div className="px-2 py-1 text-[10px] uppercase text-[#737373] flex items-center gap-1.5">
                            <AntigravityIcon className="w-3 h-3 shrink-0" />
                            <span>Antigravity Account</span>
                          </div>
                          {agyAccounts.map((acc) => (
                            <button role="menuitem"
                              key={acc.id}
                              onClick={() => {
                                setWtMenu(null);
                                if (!acc.is_global_default) {
                                  void api.switchAntigravityAccount(acc.id).then(() => {
                                    qc.invalidateQueries({ queryKey: ['accounts'] });
                                    qc.invalidateQueries({ queryKey: ['usage'] });
                                  });
                                }
                              }}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#f0f0f0]">{acc.display_name}</div>
                                {(() => {
                                  const sameEmail =
                                    !!acc.email &&
                                    acc.display_name.trim().toLowerCase() === acc.email.trim().toLowerCase();
                                  const sub = sameEmail
                                    ? acc.plan_label || ''
                                    : [acc.email, acc.plan_label].filter(Boolean).join(' · ');
                                  return sub ? <div className="text-[10px] text-[#acacac] truncate">{sub}</div> : null;
                                })()}
                              </div>
                              {acc.is_global_default && <Check className="w-3 h-3 text-[#f0f0f0] shrink-0" />}
                            </button>
                          ))}
                        </>
                      )}
                    </ContextSubMenu>
                  )}
                </div>

                {/* Submenu: Copy > */}
                <div className="relative" onMouseEnter={() => setSubMenu('copy')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('copy')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Copy className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Copy</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'copy' && (
                    <ContextSubMenu className="w-48">
                      <button role="menuitem"
                        onClick={() => {
                          navigator.clipboard?.writeText(targetWt.path);
                          setWtMenu(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Copy Worktree Path
                      </button>
                      <button role="menuitem"
                        onClick={() => {
                          navigator.clipboard?.writeText(targetWt.branch || targetWt.name);
                          setWtMenu(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Copy Branch Name
                      </button>
                      {targetWt.head && (
                        <button role="menuitem"
                          onClick={() => {
                            navigator.clipboard?.writeText(targetWt.head!);
                            setWtMenu(null);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                        >
                          Copy HEAD SHA ({targetWt.head})
                        </button>
                      )}
                    </ContextSubMenu>
                  )}
                </div>

                {/* Submenu: Parent & Children > */}
                <div className="relative" onMouseEnter={() => setSubMenu('parent')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('parent')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <GitBranch className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Parent &amp; Children</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'parent' && (
                    <ContextSubMenu className="w-52">
                      <button role="menuitem"
                        onClick={() => {
                          setWtMenu(null);
                          onRequestCreateWorktree(project.id);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Create Child Worktree…
                      </button>
                      {!targetWt.is_main && (
                        <>
                          {wm.parentPath && (
                            <button role="menuitem"
                              onClick={() => {
                                onUpdateWtMeta(targetWt.path, { parentPath: undefined });
                                setWtMenu(null);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-amber-300 cursor-pointer"
                            >
                              Detach from Parent
                            </button>
                          )}
                          {worktrees
                            .filter((cand) => {
                              if (pathsMatch(cand.path, targetWt.path)) return false;
                              // Prevent nesting cycles: reject any candidate that is already a descendant of targetWt.
                              let cur: string | undefined = wtMetaMap[normalizePathKey(cand.path)]?.parentPath;
                              let hops = 0;
                              while (cur && hops < 16) {
                                if (pathsMatch(cur, targetWt.path)) return false;
                                cur = wtMetaMap[normalizePathKey(cur)]?.parentPath;
                                hops++;
                              }
                              return true;
                            })
                            .slice(0, 6)
                            .map((cand) => {
                              const isCurParent = Boolean(wm.parentPath && pathsMatch(wm.parentPath, cand.path));
                              const candLabel = cand.is_main
                                ? project.name || cand.branch || 'main'
                                : cand.name || cand.branch;
                              return (
                                <button role="menuitem"
                                  key={cand.path}
                                  onClick={() => {
                                    onUpdateWtMeta(targetWt.path, { parentPath: cand.path });
                                    setWtMenu(null);
                                  }}
                                  className="w-full flex items-center justify-between gap-2 text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                                >
                                  <span className="truncate">Nest under {candLabel}</span>
                                  {isCurParent && <Check className="w-3 h-3 text-[#f0f0f0] shrink-0" />}
                                </button>
                              );
                            })}
                          <div role="separator" className="my-1 border-t border-white/[0.07]" />
                          <button role="menuitem"
                            onClick={() => {
                              toggleHideWorktree(targetWt.path);
                              setWtMenu(null);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                          >
                            {hiddenWTPaths.some((hp) => pathsMatch(hp, targetWt.path))
                              ? 'Unhide Worktree'
                              : 'Hide Worktree'}
                          </button>
                        </>
                      )}
                    </ContextSubMenu>
                  )}
                </div>

                {/* Submenu: Project Group > */}
                <div className="relative" onMouseEnter={() => setSubMenu('group')}>
                  <button role="menuitem"
                    onClick={() => setSubMenu('group')}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <FolderPlus className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Project Group</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
                  </button>
                  {subMenu === 'group' && (
                    <ContextSubMenu className="w-48">
                      <button role="menuitem"
                        onClick={async () => {
                          setWtMenu(null);
                          const g = await showPrompt({
                            title: t('sidebar.projectGroupTitle', 'Project Group'),
                            description: t('sidebar.projectGroupDescShort', 'Set group name for project "{{name}}":', { name: project.name }),
                            defaultValue: meta.group || '',
                            placeholder: t('sidebar.projectGroupPlaceholder', 'e.g. Core, Client, Experiments...'),
                            confirmLabel: t('sidebar.saveGroup', 'Save Group'),
                            allowEmpty: true,
                          });
                          if (g !== null) onUpdateMeta({ group: g.trim() || undefined });
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        {meta.group ? `Move Group (${meta.group})…` : 'New Group from Project…'}
                      </button>
                      {meta.group && (
                        <button role="menuitem"
                          onClick={() => {
                            setWtMenu(null);
                            onUpdateMeta({ group: undefined });
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-red-400 cursor-pointer"
                        >
                          Remove from Group
                        </button>
                      )}
                    </ContextSubMenu>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* Rich Delete Worktree Dialog with live uncommitted changes summary */}
      {deleteModalWt && <Suspense fallback={null}><DeleteWorktreeDialog
        projectId={project.id}
        worktree={deleteModalWt}
        runningTerminalIds={
          deleteModalWt
            ? terminals
                .filter((term) => term.status === 'running' && pathsMatch(term.cwd, deleteModalWt.path))
                .map((term) => term.id)
            : []
        }
        onClose={() => setDeleteModalWt(null)}
        onDeleted={finishWorktreeDeleted}
      /></Suspense>}

      {/* Edit Workspace Details Modal (Tako "Edit Details...") */}
      {editModalWt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-4"
          onClick={() => setEditModalWt(null)}
        >
          <div
            className="w-full max-w-md rounded-[10px] tako-dialog p-5 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#f0f0f0]">
                {t('sidebar.editWorkspaceDetailsTitle', 'Edit Workspace Details')}
              </h3>
              <span className="font-mono text-[11px] text-[#737373]">{editModalWt.branch}</span>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[#c4c4c4] font-medium">
                {t('sidebar.displayNameLabel', 'Display Name')}
              </label>
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                autoFocus
                className="w-full px-3 py-2 rounded-lg bg-[#121212] border border-white/[0.09] text-[#f0f0f0] focus:outline-none focus:border-white/[0.22]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[#c4c4c4] font-medium">
                {t('sidebar.noteCommentLabel', 'Note / Comment')}
              </label>
              <input
                value={editComment}
                onChange={(e) => setEditComment(e.target.value)}
                placeholder={t('sidebar.noteCommentPlaceholder', 'Short note for this workspace...')}
                className="w-full px-3 py-2 rounded-lg bg-[#121212] border border-white/[0.09] text-[#f0f0f0] focus:outline-none focus:border-white/[0.22]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditModalWt(null)}
                className="px-3 py-1.5 rounded-lg border border-white/[0.08] text-[#c4c4c4] hover:bg-white/[0.05] cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateWtMeta(editModalWt.path, {
                    displayName: editName.trim() || undefined,
                    comment: editComment.trim() || undefined,
                  });
                  setEditModalWt(null);
                }}
                className="px-4 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] font-semibold cursor-pointer"
              >
                {t('common.save', 'Save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const WorkspaceTreePanel: React.FC<WorkspaceTreePanelProps> = ({
  navigationSection,
  activityView,
  onActivityViewChange,
  botsSection,
  hostPlatform,
  projects,
  activeProjectId,
  activeWorktreePath,
  openTabIds,
  terminals,
  hasNativePicker,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickCreateWorkspace,
  onQuickStartCodex,
  onQuickStartShell,
  onAttachTerminal,
  onRequestResume,
  onKillTerminal,
  onAddProject,
  onNativePickFolder,
  onOpenSettings,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const visibleDocument=useDocumentVisible();
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts,enabled:visibleDocument,staleTime:30_000,refetchOnWindowFocus:true });
  const allSessionsQ = useQuery({
    ...useSessionListOptions(),
  });
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [metaMap, setMetaMap] = useState<ProjectUIMetaMap>(() => loadProjectMetaMap());
  const [wtMetaMap, setWtMetaMap] = useState<WorktreeUIMetaMap>(() => loadWorktreeMetaMap());

  useEffect(() => {
    const onProjectMeta = () => setMetaMap(loadProjectMetaMap());
    const onWtMeta = () => setWtMetaMap(loadWorktreeMetaMap());
    const onOrder = (event: Event) => {
      if ((event as CustomEvent<{ added?: boolean }>).detail?.added) setProjectOrderBy('default');
      try {
        const raw = localStorage.getItem('tako_project_order_v1');
        const parsed = raw ? JSON.parse(raw) : [];
        setCustomProjectOrder(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
      } catch {
        // ignore
      }
    };
    window.addEventListener('tako:project-meta-updated', onProjectMeta);
    window.addEventListener(WORKTREE_META_UPDATED_EVENT, onWtMeta);
    window.addEventListener('tako:project-order-updated', onOrder);
    return () => {
      window.removeEventListener('tako:project-meta-updated', onProjectMeta);
      window.removeEventListener(WORKTREE_META_UPDATED_EVENT, onWtMeta);
      window.removeEventListener('tako:project-order-updated', onOrder);
    };
  }, []);
  const [showHiddenProjects, setShowHiddenProjects] = useState(false);
  const [projectsSectionCollapsed, setProjectsSectionCollapsed] = useState(false);
  const [projectExpanded, setProjectExpanded] = useState<Record<string, boolean>>({});
  const [localAgentsViewActive, setLocalAgentsViewActive] = useState(false);
  const agentsViewActive = activityView ?? localAgentsViewActive;
  const setAgentsViewActive = (value: React.SetStateAction<boolean>) => {
    const next = typeof value === 'function' ? value(agentsViewActive) : value;
    setLocalAgentsViewActive(next); onActivityViewChange?.(next);
  };
  const [activityFilter, setActivityFilter] = useState('');
  const [selectedActivityKey, setSelectedActivityKey] = useState<string | null>(null);
  const [collapsedActivityGroups, setCollapsedActivityGroups] = useState<Record<string, boolean>>({});
  const [clearedActivityKeys, setClearedActivityKeys] = useState<Record<string, boolean>>({});
  const [, setActivityTimeTick] = useState(0);

  // Refresh relative timestamps (now -> 1m -> 2m) every 30s while Activity View is visible
  useEffect(() => {
    if (!agentsViewActive || !visibleDocument) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setActivityTimeTick((n) => n + 1);
      }
    }, 30_000);
    return () => window.clearInterval(id);
  }, [agentsViewActive,visibleDocument]);
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
  const [addProjectMenuOpen, setAddProjectMenuOpen] = useState(false);
  const [addProjectHostSubOpen, setAddProjectHostSubOpen] = useState(false);
  const [addRemoteHostSubOpen, setAddRemoteHostSubOpen] = useState(false);
  const [addProjectFocusIdx, setAddProjectFocusIdx] = useState<number>(0);
  const [addProjectRequest, setAddProjectRequest] = useState<AddProjectEntryRequest | null>(null);
  const [browsingProjectFolder, setBrowsingProjectFolder] = useState(false);
  const [isSidebarDragOver, setIsSidebarDragOver] = useState(false);
  const [isHandlingDrop, setIsHandlingDrop] = useState(false);
  const sidebarDropRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const lastDropTimestampRef = useRef(0);
  const nextAddReqIdRef = useRef(1);
  const [projectOrderBy, setProjectOrderBy] = useState<'default' | 'alphabetical'>('default');
  const [customProjectOrder, setCustomProjectOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('tako_project_order_v1');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null);
  const [dragPointerPos, setDragPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    projectId: string;
    position: 'before' | 'after';
    groupName?: string;
  } | null>(null);
  const dragSwallowClickRef = useRef(false);
  const projectDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => projectDragCleanupRef.current?.(), []);
  const [agentDisplayMode, setAgentDisplayMode] = useState<'compact' | 'expanded' | 'hidden'>('compact');
  const [showAgentModels, setShowAgentModels] = useState(true);
  const [hideSleepingWorkspaces, setHideSleepingWorkspaces] = useState(false);
  const optionsMenuRef = useRef<HTMLDivElement | null>(null);
  const optionsMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const [optionsMenuPos, setOptionsMenuPos] = useState<{ top: number; left: number } | null>(null);
  const addProjectMenuRef = useRef<HTMLDivElement | null>(null);
  const addProjectMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const [addProjectMenuPos, setAddProjectMenuPos] = useState<{ top: number; left: number } | null>(null);

  const computeClampedPopoverPos = (anchorEl: HTMLElement | null, menuWidth: number) => {
    if (!anchorEl) return null;
    const rect = anchorEl.getBoundingClientRect();
    const pad = 8;
    const vw = window.innerWidth;
    const left = Math.min(Math.max(pad, rect.left), Math.max(pad, vw - menuWidth - pad));
    const top = Math.min(rect.bottom + 6, Math.max(pad, window.innerHeight - 240));
    return { top, left };
  };

  const openAddProjectRequest = (req: AddProjectEntryRequestInput) => {
    const id = nextAddReqIdRef.current++;
    setAddProjectRequest({ ...req, id });
  };

  const handleBrowseFolderMenuAction = async () => {
    setAddProjectMenuOpen(false);
    setAddProjectHostSubOpen(false);
    setAddRemoteHostSubOpen(false);
    if (window.takoDesktop?.PickFolder) {
      try {
        const picked = await window.takoDesktop.PickFolder();
        if (picked) {
          openAddProjectRequest({ kind: 'picked-path', path: picked });
        }
        return;
      } catch {
        // Fallback to in-app folder picker below
      }
    }
    setBrowsingProjectFolder(true);
  };

  const handleNativeDroppedPaths = React.useCallback(
    async (paths: string[]) => {
      if (!Array.isArray(paths) || paths.length === 0) return;
      const now = Date.now();
      if (now - lastDropTimestampRef.current < 800) {
        return;
      }
      lastDropTimestampRef.current = now;

      if (paths.length > 1) {
        await showAlert({
          title: t('sidebar.dropOneAtATimeTitle', 'Drop one folder at a time'),
          description: t('sidebar.dropOneAtATimeDesc', 'Please drop one folder at a time onto the sidebar.'),
        });
        return;
      }

      const targetPath = (paths[0] || '').trim();
      if (!targetPath) return;

      setIsHandlingDrop(true);
      try {
        const inspected = await api.inspectProjectFolder(targetPath);
        if (inspected?.selected_path) {
          openAddProjectRequest({
            kind: 'picked-path',
            path: inspected.selected_path,
            preloadedInspect: inspected,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isNotDir = /not a directory|not a folder|file/i.test(msg);
        await showAlert({
          title: isNotDir
            ? t('sidebar.dropFolderOnlyTitle', 'Drop a folder to add it as a project')
            : t('sidebar.dropFailedTitle', 'Could not add dropped folder'),
          description: isNotDir
            ? t('sidebar.dropFolderOnlyDesc', 'Only folders and Git repositories can be dropped onto the sidebar.')
            : msg,
        });
      } finally {
        setIsHandlingDrop(false);
      }
    },
    [t],
  );

  useEffect(() => {
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
    };
    const onCustomNativeDrop = (ev: Event) => {
      clearDrag();
      const detail = (ev as CustomEvent<{ x?: number; y?: number; paths?: string[] }>).detail;
      const paths = detail?.paths;
      if (Array.isArray(paths) && paths.length > 0) {
        void handleNativeDroppedPaths(paths);
      }
    };
    document.addEventListener('drop', clearDrag, true);
    document.addEventListener('dragend', clearDrag, true);
    window.addEventListener('tako:native-file-drop', onCustomNativeDrop);
    return () => {
      document.removeEventListener('drop', clearDrag, true);
      document.removeEventListener('dragend', clearDrag, true);
      window.removeEventListener('tako:native-file-drop', onCustomNativeDrop);
    };
  }, [handleNativeDroppedPaths]);

  const hasFileDragType = (dt: DataTransfer | null): boolean => {
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.includes('Files') || types.includes('application/x-moz-file');
  };

  const handleSidebarDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileDragType(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsSidebarDragOver(true);
  };

  const handleSidebarDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileDragType(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleSidebarDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileDragType(e.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsSidebarDragOver(false);
    }
  };

  const handleSidebarDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileDragType(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();

    const now = Date.now();
    if (now - lastDropTimestampRef.current < 800) {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
      return;
    }

    const files = Array.from(e.dataTransfer.files || []);
    const items = Array.from(e.dataTransfer.items || []);
    if (files.length > 1) {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
      await showAlert({
        title: t('sidebar.dropOneAtATimeTitle', 'Drop one folder at a time'),
        description: t('sidebar.dropOneAtATimeDesc', 'Please drop one folder at a time onto the sidebar.'),
      });
      return;
    }

    // 1. Check if native file path is directly exposed on File or text/uri-list
    const firstFile = files[0] as (File & { path?: string }) | undefined;
    let rawPath = firstFile?.path || '';
    if (!rawPath) {
      const uriList = e.dataTransfer.getData('text/uri-list') || '';
      if (uriList.startsWith('file:///')) {
        try {
          const uri = new URL(uriList.split(/\r?\n/).find((line) => line.startsWith('file:')) || '');
          if (uri.protocol === 'file:' && (!uri.hostname || uri.hostname === 'localhost')) {
            const path = decodeURIComponent(uri.pathname);
            rawPath = /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
          }
        } catch {
          // Invalid file URLs are handled by the regular drop fallback.
        }
      }
    }
    if (rawPath && (/^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith('\\\\') || rawPath.startsWith('/'))) {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
      await handleNativeDroppedPaths([rawPath]);
      return;
    }

    // Capture webkitGetAsEntry synchronously before any await because browsers clear DataTransfer after the drop tick.
    const firstItem = items[0] as (DataTransferItem & { webkitGetAsEntry?: () => any }) | undefined;
    const entry: any = firstItem?.webkitGetAsEntry ? firstItem.webkitGetAsEntry() : null;

    // If running inside WebView2 / Wails desktop, forward File objects via postMessageWithAdditionalObjects
    // so Wails extracts the exact OS path via ICoreWebView2File.GetPath() and emits 'tako:native-file-drop'.
    const webview = (window as any).chrome?.webview;
    if (webview?.postMessageWithAdditionalObjects && files.length > 0) {
      try {
        webview.postMessageWithAdditionalObjects(
          `file:drop:${Math.round(e.clientX)}:${Math.round(e.clientY)}`,
          files,
        );
      } catch {
        // Ignore and fall back to heuristic resolver below
      }
      const waitDeadline = Date.now() + 260;
      while (Date.now() < waitDeadline) {
        if (Date.now() - lastDropTimestampRef.current < 800) {
          dragDepthRef.current = 0;
          setIsSidebarDragOver(false);
          return;
        }
        await new Promise((r) => window.setTimeout(r, 25));
      }
    } else if (window.takoDesktop) {
      await new Promise((r) => window.setTimeout(r, 80));
      if (Date.now() - lastDropTimestampRef.current < 800) {
        dragDepthRef.current = 0;
        setIsSidebarDragOver(false);
        return;
      }
    }

    // 2. WebView2 / Browser fallback: inspect webkitGetAsEntry() directory name + child entries
    // IMPORTANT: Set isHandlingDrop(true) BEFORE clearing isSidebarDragOver(false) so the overlay
    // transitions seamlessly from "Drop folder to add project" -> "Checking folder" without unmounting!
    if (entry && !entry.isDirectory) {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
      await showAlert({
        title: t('sidebar.dropFolderOnlyTitle', 'Drop a folder to add it as a project'),
        description: t('sidebar.dropFolderOnlyDesc', 'Only folders and Git repositories can be dropped onto the sidebar.'),
      });
      return;
    }

    let folderName = entry?.name || firstFile?.name || '';
    if (!folderName) {
      dragDepthRef.current = 0;
      setIsSidebarDragOver(false);
      return;
    }

    lastDropTimestampRef.current = now;
    setIsHandlingDrop(true);
    dragDepthRef.current = 0;
    setIsSidebarDragOver(false);

    const childNames: string[] = [];
    if (entry?.createReader) {
      try {
        const reader = entry.createReader();
        const entries: any[] = await new Promise((resolve) => {
          reader.readEntries(
            (res: any[]) => resolve(res || []),
            () => resolve([]),
          );
        });
        for (const child of entries.slice(0, 25)) {
          if (child?.name) childNames.push(child.name);
        }
      } catch {
        // Ignore reader error
      }
    }

    try {
      const resolved = await api.resolveDroppedFolder({
        path: rawPath || undefined,
        name: folderName,
        child_names: childNames,
      });
      if (resolved?.selected_path) {
        // Pass preloadedInspect directly so AddProjectModal opens the final dialog step immediately
        // in 1 single render without flashing or making a duplicate /api/v1/projects/inspect request!
        openAddProjectRequest({
          kind: 'picked-path',
          path: resolved.selected_path,
          preloadedInspect: resolved,
        });
      }
    } catch (err) {
      await showAlert({
        title: t('sidebar.dropFailedTitle', 'Could not add dropped folder'),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsHandlingDrop(false);
    }
  };

  useEffect(() => {
    if (!addProjectMenuOpen) {
      setAddProjectHostSubOpen(false);
      setAddRemoteHostSubOpen(false);
      setAddProjectFocusIdx(0);
    }
  }, [addProjectMenuOpen]);

  useEffect(() => {
    if (!optionsMenuOpen && !addProjectMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        optionsMenuOpen &&
        optionsMenuRef.current &&
        !optionsMenuRef.current.contains(target) &&
        (!optionsMenuPortalRef.current || !optionsMenuPortalRef.current.contains(target))
      ) {
        setOptionsMenuOpen(false);
      }
      if (
        addProjectMenuOpen &&
        addProjectMenuRef.current &&
        !addProjectMenuRef.current.contains(target) &&
        (!addProjectMenuPortalRef.current || !addProjectMenuPortalRef.current.contains(target))
      ) {
        setAddProjectMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!addProjectMenuOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setAddProjectMenuOpen(false);
      } else if (e.key === 'ArrowDown' && !addProjectHostSubOpen) {
        e.preventDefault();
        setAddProjectFocusIdx((i) => (i + 1) % 3);
      } else if (e.key === 'ArrowUp' && !addProjectHostSubOpen) {
        e.preventDefault();
        setAddProjectFocusIdx((i) => (i + 2) % 3);
      } else if (e.key === 'Enter' && !addProjectHostSubOpen) {
        e.preventDefault();
        if (addProjectFocusIdx === 0) {
          void handleBrowseFolderMenuAction();
        } else if (addProjectFocusIdx === 1) {
          setAddProjectMenuOpen(false);
          openAddProjectRequest({ kind: 'clone' });
        } else if (addProjectFocusIdx === 2) {
          setAddProjectMenuOpen(false);
          openAddProjectRequest({ kind: 'create' });
        }
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [optionsMenuOpen, addProjectMenuOpen, addProjectHostSubOpen, addProjectFocusIdx]);

  const updateProjectMeta = (projectId: string, patch: Partial<ProjectUIMeta>) => {
    setMetaMap((prev) => {
      const next: ProjectUIMetaMap = {
        ...prev,
        [projectId]: {
          ...(prev[projectId] ?? {}),
          ...patch,
        },
      };
      saveProjectMetaMap(next);
      return next;
    });
  };

  const updateWorktreeMeta = (wtPath: string, patch: Partial<WorktreeUIMeta>) => {
    const key = normalizePathKey(wtPath);
    if (!key) return;
    setWtMetaMap((prev) => {
      const next: WorktreeUIMetaMap = {
        ...prev,
        [key]: {
          ...(prev[key] ?? {}),
          ...patch,
        },
      };
      saveWorktreeMetaMap(next);
      return next;
    });
  };

  const handleRemoveProject = async (project: Project) => {
    const ok = await showConfirm({
      title: t('sidebar.removeProjectConfirmTitle', 'Remove "{{name}}" from Tako?', { name: project.name }),
      description: t(
        'sidebar.removeProjectConfirmDesc',
        'This project will be removed from Tako.\nSource code and files on disk at {{path}} will NOT be deleted.',
        { path: project.display_path },
      ),
      confirmLabel: t('sidebar.removeProjectConfirmBtn', 'Remove Project'),
      danger: true,
    });
    if (!ok) {
      return;
    }
    try {
      await api.deleteProject(project.id);
      qc.invalidateQueries({ queryKey: ['projects'] });
      if (activeProjectId === project.id) {
        const remaining = projects.filter((p) => p.id !== project.id);
        if (remaining[0]) {
          onSelectWorktree(remaining[0].id, remaining[0].display_path, remaining[0].git_branch);
        }
      }
    } catch (err: any) {
      await showAlert({
        title: t('sidebar.removeProjectConfirmBtn', 'Remove Project'),
        description: err.message || 'Failed to remove project from Tako.',
      });
    }
  };

  const hiddenProjects = React.useMemo(
    () => projects.filter((p) => metaMap[p.id]?.hidden),
    [projects, metaMap],
  );
  const hiddenProjectsCount = hiddenProjects.length;
  const [hiddenProjectsExpanded, setHiddenProjectsExpanded] = useState(false);
  const listViewportRef = useRef<HTMLDivElement>(null);

  const scrollToActiveWorkspace = () => {
    const el = listViewportRef.current?.querySelector('[data-active-workspace="true"]');
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };
  const visibleProjects = React.useMemo(() => {
    const base = showHiddenProjects
      ? projects
      : projects.filter((p) => !metaMap[p.id]?.hidden);
    if (projectOrderBy === 'alphabetical') {
      return [...base].sort((a, b) => a.name.localeCompare(b.name));
    }
    if (customProjectOrder.length === 0) return base;
    const rank = new Map<string, number>();
    customProjectOrder.forEach((id, idx) => rank.set(id, idx));
    return [...base].sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return 0;
    });
  }, [projects, metaMap, showHiddenProjects, projectOrderBy, customProjectOrder]);

  const reorderProject = (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after',
    targetGroup?: string,
  ) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const currentIds = visibleProjects.map((p) => p.id);
    // Include any hidden projects in their existing positions so order isn't lost
    for (const p of projects) {
      if (!currentIds.includes(p.id)) currentIds.push(p.id);
    }
    const filtered = currentIds.filter((id) => id !== sourceId);
    const targetIdx = filtered.indexOf(targetId);
    if (targetIdx < 0) return;
    const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
    filtered.splice(insertIdx, 0, sourceId);

    setCustomProjectOrder(filtered);
    try {
      localStorage.setItem('tako_project_order_v1', JSON.stringify(filtered));
    } catch {
      // ignore storage errors
    }
    pushSyncedPref('project_order', filtered);
    if (projectOrderBy !== 'default') {
      setProjectOrderBy('default');
    }
    const sourceGroup = metaMap[sourceId]?.group?.trim() || undefined;
    const normTargetGroup = targetGroup?.trim() || undefined;
    if (sourceGroup !== normTargetGroup) {
      updateProjectMeta(sourceId, { group: normTargetGroup });
    }
  };

  const startProjectPointerDrag = (e: React.PointerEvent, projectId: string) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const target = e.target as HTMLElement | null;
    if (!target?.closest('[data-project-header="true"]')) return;
    const fromHandle = Boolean(target.closest('[data-project-drag-handle="true"]'));
    if (!fromHandle && (e.pointerType === 'touch' || target.closest('button, input, textarea'))) return;
    projectDragCleanupRef.current?.();
    const pointerId = e.pointerId;
    const captureTarget = e.currentTarget;
    if (fromHandle) {
      e.preventDefault();
      captureTarget.setPointerCapture(pointerId);
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let pointerY = startY;
    let scrollFrame: number | null = null;
    let previousFrame = performance.now();
    const previousUserSelect = document.body.style.userSelect;
    let active = false;
    let latestTarget: { projectId: string; position: 'before' | 'after'; groupName?: string } | null =
      null;

    const resolveDropTarget = (clientY: number) => {
      const container = listViewportRef.current;
      if (!container) return null;
      const nodes = Array.from(
        container.querySelectorAll<HTMLElement>('[data-project-drag-item]'),
      );
      for (const node of nodes) {
        const pid = node.dataset.projectDragItem;
        if (!pid || pid === projectId) continue;
        const rect = node.getBoundingClientRect();
        if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
          const pos: 'before' | 'after' =
            clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          return {
            projectId: pid,
            position: pos,
            groupName: node.dataset.projectDragGroup || undefined,
          };
        }
      }
      return null;
    };

    const autoScroll = (now: number) => {
      const container = listViewportRef.current;
      const dt = Math.min(now - previousFrame, 32);
      previousFrame = now;
      if (container) {
        const rect = container.getBoundingClientRect();
        const edge = Math.min(40, rect.height / 4);
        const speed = pointerY < rect.top + edge
          ? -Math.min(1, (rect.top + edge - pointerY) / edge)
          : pointerY > rect.bottom - edge
            ? Math.min(1, (pointerY - rect.bottom + edge) / edge)
            : 0;
        const before = container.scrollTop;
        container.scrollTop += speed * dt * 0.5;
        if (container.scrollTop !== before) {
          latestTarget = resolveDropTarget(Math.max(rect.top + 1, Math.min(rect.bottom - 1, pointerY)));
          setDropTarget(latestTarget);
        }
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      pointerY = ev.clientY;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!active) {
        if (Math.hypot(dx, dy) < 5) return;
        active = true;
        setDraggingProjectId(projectId);
        document.body.classList.add('tako-dragging-grabbing');
        document.body.style.userSelect = 'none';
        previousFrame = performance.now();
        scrollFrame = requestAnimationFrame(autoScroll);
      }
      setDragPointerPos({ x: ev.clientX, y: ev.clientY });
      const next = resolveDropTarget(ev.clientY);
      latestTarget = next;
      setDropTarget(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', cleanup);
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
      if (captureTarget.hasPointerCapture(pointerId)) captureTarget.releasePointerCapture(pointerId);
      projectDragCleanupRef.current = null;
      if (active) {
        document.body.classList.remove('tako-dragging-grabbing');
        document.body.style.userSelect = previousUserSelect;
        setDraggingProjectId(null);
        setDragPointerPos(null);
        setDropTarget(null);
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (active) {
        dragSwallowClickRef.current = true;
        setTimeout(() => {
          dragSwallowClickRef.current = false;
        }, 0);
        if (latestTarget) {
          reorderProject(projectId, latestTarget.projectId, latestTarget.position, latestTarget.groupName);
        }
      }
      cleanup();
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    };

    projectDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', cleanup);
  };

  // Auto-mark background workspaces as unread when an agent finishes or requests approval
  const prevTermStatesRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const prev = prevTermStatesRef.current;
    const nextMap: Record<string, string> = {};
    for (const term of terminals) {
      const curState = term.activity_state || 'idle';
      nextMap[term.id] = curState;
      if (!resolveTerminalProvider(term, accountsQ.data?.items ?? [])) continue;
      const oldState = prev[term.id];
      if (!oldState || oldState === curState) continue;
      const becameAttention =
        curState === 'permission' || (oldState === 'working' && curState === 'done');
      if (!becameAttention || !term.cwd) continue;
      if (activeWorktreePath && pathsMatch(term.cwd, activeWorktreePath)) continue;
      const key = normalizePathKey(term.cwd);
      if (!key) continue;
      const curMeta = wtMetaMap[key];
      if (curMeta?.muted || curMeta?.unread) continue;
      updateWorktreeMeta(term.cwd, { unread: true });
    }
    prevTermStatesRef.current = nextMap;
  }, [terminals, activeWorktreePath, wtMetaMap]);

  // Shared helpers for Activity Bell Badge & Activity View (consistent filtering & deduplication)
  const knownProjectIds = new Set(projects.map((p) => p.id));
  const knownProjectPaths = projects
    .map((p) => normalizePathKey(p.display_path))
    .filter(Boolean);
  const belongsToRegisteredProject = (projectId?: string | null, normPath?: string) => {
    if (projectId && knownProjectIds.has(projectId)) return true;
    if (!normPath) return false;
    return knownProjectPaths.some(
      (p) => normPath === p || normPath.startsWith(p + '/') || normPath.startsWith(p + '\\'),
    );
  };
  const liveBadgeAgentTerminals = liveActivityTerminals(terminals, accountsQ.data?.items ?? []);

  // Compute SidebarActivityBadge counts (attention -> working -> unread priority)
  const liveBadgeEffectiveStates = liveBadgeAgentTerminals.map((t) => resolveEffectiveAgentState(t));
  const attentionAgentCount = liveBadgeEffectiveStates.filter(
    (st) => st === 'permission',
  ).length;
  const workingAgentCount = liveBadgeEffectiveStates.filter(
    (st) => st === 'working' || st === 'monitoring',
  ).length;
  const unreadWorkspaceCount = Object.entries(wtMetaMap).filter(
    ([normPath, m]) => Boolean(m?.unread) && belongsToRegisteredProject(undefined, normPath),
  ).length;
  const activityBadgeCount = attentionAgentCount || workingAgentCount || unreadWorkspaceCount;
  const activeFilterCount =
    (hideSleepingWorkspaces ? 1 : 0) +
    (showHiddenProjects ? 1 : 0) +
    (agentDisplayMode !== 'compact' ? 1 : 0) +
    (!showAgentModels ? 1 : 0);
  const allSessions = allSessionsQ.data?.items ?? [];

  const groupedSections = React.useMemo(() => {
    const groups = new Map<string, Project[]>();
    const ungrouped: Project[] = [];
    for (const p of visibleProjects) {
      const g = metaMap[p.id]?.group?.trim();
      if (g) {
        const list = groups.get(g) ?? [];
        list.push(p);
        groups.set(g, list);
      } else {
        ungrouped.push(p);
      }
    }
    return { groups: Array.from(groups.entries()), ungrouped };
  }, [visibleProjects, metaMap]);

  void openTabIds;
  void onAttachTerminal;

  const accounts = accountsQ.data?.items ?? [];

  return (
    <div
      ref={sidebarDropRef}
      style={{ ['--wails-drop-target' as string]: 'drop' } as React.CSSProperties}
      onDragEnter={handleSidebarDragEnter}
      onDragOver={handleSidebarDragOver}
      onDragLeave={handleSidebarDragLeave}
      onDrop={(e) => void handleSidebarDrop(e)}
      className="relative flex flex-col h-full text-xs select-none bg-[#2a2a2a] text-[#f0f0f0]"
    >
      {/* Sidebar Project Drop Affordance Overlay */}
      {(isSidebarDragOver || isHandlingDrop) && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-1.5 rounded-md border border-white/[0.18] bg-[#353535]/95 px-4 text-center text-[#f0f0f0] shadow-xs">
          {isHandlingDrop ? (
            <Loader2 className="w-5 h-5 animate-spin text-[#acacac]" />
          ) : (
            <FolderPlus className="w-5 h-5 text-[#acacac]" />
          )}
          <div className="text-sm font-medium">
            {isHandlingDrop
              ? t('sidebar.dropCheckingTitle', 'Checking folder')
              : t('sidebar.dropReadyTitle', 'Drop folder to add project')}
          </div>
          <div className="text-xs text-[#acacac]">
            {isHandlingDrop
              ? t('sidebar.dropCheckingDesc', 'Preparing the project add flow')
              : t('sidebar.dropReadyDesc', 'Local folders and Git repositories')}
          </div>
        </div>
      )}
      {/* Search Input + Projects Header */}
      <div className="shrink-0 px-2 pt-2 pb-0">
        <div className="group flex h-8 w-full items-center gap-2 rounded-md bg-[#f0f0f0]/[0.05] px-2 transition-colors hover:bg-[#f0f0f0]/[0.08] focus-within:bg-[#f0f0f0]/[0.08]">
          <Search className="size-4 shrink-0 text-[#f0f0f0]/55" strokeWidth={1.75} />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('sidebar.searchPlaceholder', 'Search')}
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] font-medium leading-none tracking-tight text-[#f0f0f0] placeholder:text-[#f0f0f0]/60 focus:outline-none"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="shrink-0 text-[#f0f0f0]/50 hover:text-[#f0f0f0] cursor-pointer"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <span className="pointer-events-none hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
              <kbd className="min-w-4 rounded border border-white/[0.08] bg-[#f0f0f0]/[0.08] px-1 py-px text-[9px] font-mono text-[#f0f0f0]/55">
                Ctrl+P
              </kbd>
            </span>
          )}
        </div>
        <button
          type="button"
          aria-pressed={agentsViewActive}
          onClick={() => setAgentsViewActive((value) => !value)}
          className={`mt-1 flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium text-[#acacac] hover:bg-[#353535] hover:text-[#f0f0f0] ${agentsViewActive ? 'bg-white/10 text-[#f0f0f0]' : 'bg-white/[0.03]'}`}
        >
          <LayoutDashboard className="size-4 shrink-0" />
          <span className="truncate">{t('sidebar.agentDashboard', 'Agent Dashboard')}</span>
        </button>
      </div>
      {botsSection}
      {navigationSection}
      <div className="shrink-0 px-2 pb-0">
        {/* SidebarSectionHeader: [v Projects]   [Bell•0] [SlidersHorizontal] [FolderPlus] [Plus] */}
        <div className="group/sidebar-header mt-2 flex h-8 items-center justify-between gap-1.5">
          {agentsViewActive ? (
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#acacac]/90 pl-1">
              {t('sidebar.projectsHeader', 'Projects')}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setProjectsSectionCollapsed((v) => !v)}
              title={
                projectsSectionCollapsed
                  ? t('sidebar.expandProjects', 'Expand Projects')
                  : t('sidebar.collapseProjects', 'Collapse Projects')
              }
              className="group/fold flex h-full min-w-0 items-center gap-1 rounded-md text-left text-xs font-semibold text-[#acacac]/80 cursor-pointer"
            >
              <span className="truncate pl-2 pr-0.5">
                {t('sidebar.projectsHeader', 'Projects')}
              </span>
              <span className={`flex size-5 shrink-0 items-center justify-center rounded-md transition-opacity duration-200 group-hover/fold:bg-white/10 group-hover/fold:text-white ${projectsSectionCollapsed ? '' : '[@media(hover:hover)]:opacity-0 group-hover/sidebar-header:opacity-100 group-focus-visible/fold:opacity-100'}`}><ChevronDown size={12} className={projectsSectionCollapsed ? '-rotate-90' : ''} /></span>
            </button>
          )}

          {!agentsViewActive && !projectsSectionCollapsed && projects.length > 0 && (
            <TakoTooltip content={projects.every((project) => projectExpanded[project.id] === false) ? 'Expand all projects' : 'Collapse all projects'}>
              <button type="button" aria-label={projects.every((project) => projectExpanded[project.id] === false) ? 'Expand all projects' : 'Collapse all projects'} className="flex size-6 shrink-0 items-center justify-center rounded-md text-[#acacac]/80 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/sidebar-header:opacity-100 focus-visible:opacity-100 hover:bg-white/10 hover:text-white" onClick={() => { const expand = projects.every((project) => projectExpanded[project.id] === false); setProjectExpanded(Object.fromEntries(projects.map((project) => [project.id, expand]))); }}>
                {projects.every((project) => projectExpanded[project.id] === false) ? <ChevronsUpDown size={10} /> : <ChevronsDownUp size={10} />}
              </button>
            </TakoTooltip>
          )}
          {!agentsViewActive && <span className="min-w-0 flex-1" />}

          <div className="flex shrink-0 items-center gap-1">
            {/* 1. Tako Activity Bell Button with Status Dot & Superscript Count */}
            <TakoTooltip
              content={
                agentsViewActive
                  ? t('sidebar.turnOffActivityView', 'Turn off activity view')
                  : t('sidebar.viewActivity', 'View activity ({{count}})', { count: activityBadgeCount })
              }
            >
              <button
                type="button"
                onClick={() => setAgentsViewActive((v) => !v)}
                aria-pressed={agentsViewActive}
                className={`order-3 relative flex h-6 w-6 items-center justify-center rounded-md outline-none focus-visible:ring-1 focus-visible:ring-white/30 transition-colors cursor-pointer ${
                  agentsViewActive
                    ? 'bg-white/[0.12] text-[#f0f0f0] hover:bg-white/[0.15]'
                    : 'text-[#acacac] hover:bg-white/[0.06] hover:text-[#f0f0f0]'
                }`}
              >
                <span className="relative h-5 w-5 shrink-0">
                  <Bell className="absolute left-0.5 top-1 size-3.5" />
                  {activityBadgeCount > 0 && (
                  <span className="pointer-events-none absolute inset-0">
                    <span className="absolute right-0 top-0 flex h-2 w-3 items-center justify-center">
                      {attentionAgentCount > 0 ? (
                        <MessageCircleQuestion className="size-2 text-orange-500" />
                      ) : (
                        <span
                          className={`size-1 rounded-full ${
                            workingAgentCount > 0
                              ? 'bg-amber-400'
                              : unreadWorkspaceCount > 0
                                ? 'bg-blue-400'
                                : 'bg-[#acacac]'
                          }`}
                        />
                      )}
                    </span>
                    <span className="absolute right-0 top-2.5 flex h-2.5 w-3 items-center justify-center">
                      <span
                        className={`z-[3] text-[11px] font-semibold leading-[11px] text-[#f0f0f0] [text-shadow:0px_1px_1px_#171717] ${
                          activityBadgeCount > 9 ? 'tracking-[-0.02em]' : ''
                        } ${activityBadgeCount > 99 ? 'origin-center scale-x-65' : ''}`}
                      >
                        {activityBadgeCount > 99 ? '99+' : activityBadgeCount}
                      </span>
                    </span>
                  </span>
                  )}
                </span>
              </button>
            </TakoTooltip>

            {/* 2. Tako Workspace Options Button (SlidersHorizontal) */}
            <div ref={optionsMenuRef} className={`order-1 relative flex items-center transition-opacity ${optionsMenuOpen ? '' : '[@media(hover:hover)]:opacity-0 group-hover/sidebar-header:opacity-100 focus-within:opacity-100'}`}>
              <TakoTooltip
                content={
                  activeFilterCount > 0
                    ? `Workspace options (${activeFilterCount} active)`
                    : 'Workspace options'
                }
              >
                <button
                  type="button"
                  onClick={() => {
                    setAddProjectMenuOpen(false);
                    setOptionsMenuOpen((v) => {
                      const next = !v;
                      if (next) setOptionsMenuPos(computeClampedPopoverPos(optionsMenuRef.current, 256));
                      return next;
                    });
                  }}
                  className={`relative flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    optionsMenuOpen
                      ? 'bg-white/[0.1] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:bg-white/[0.06] hover:text-[#f0f0f0]'
                  }`}
                >
                  <SlidersHorizontal className="size-3.5" strokeWidth={1.85} />
                  {activeFilterCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-3 min-w-3 items-center justify-center rounded-full bg-amber-500 px-0.5 text-[8.5px] font-bold text-[#171717]">
                      {activeFilterCount}
                    </span>
                  )}
                </button>
              </TakoTooltip>

              {optionsMenuOpen &&
                optionsMenuPos &&
                createPortal(
                  <div
                    ref={optionsMenuPortalRef}
                    style={{ top: optionsMenuPos.top, left: optionsMenuPos.left }}
                    className="fixed z-[90] w-64 max-w-[calc(100vw-16px)] rounded-[12px] tako-popover p-2 text-xs text-[#e5e5e5] space-y-2"
                  >
                  <div className="px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#808080]">
                    Workspace Options
                  </div>

                  {/* Project Order */}
                  <div className="space-y-1 px-1">
                    <div className="text-[11px] text-[#acacac]">Project order</div>
                    <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[#141414] border border-white/[0.06]">
                      {(
                        [
                          { id: 'default', label: 'Default' },
                          { id: 'alphabetical', label: 'A → Z' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setProjectOrderBy(opt.id)}
                          className={`py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                            projectOrderBy === opt.id
                              ? 'bg-[#262626] text-[#f0f0f0]'
                              : 'text-[#acacac] hover:text-[#d4d4d4]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Agent Activity Display Mode */}
                  <div className="space-y-1 px-1">
                    <div className="text-[11px] text-[#acacac]">Agent rows on cards</div>
                    <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#141414] border border-white/[0.06]">
                      {(
                        [
                          { id: 'compact', label: 'Compact' },
                          { id: 'expanded', label: 'Expanded' },
                          { id: 'hidden', label: 'Hidden' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAgentDisplayMode(opt.id)}
                          className={`py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                            agentDisplayMode === opt.id
                              ? 'bg-[#262626] text-[#f0f0f0]'
                              : 'text-[#acacac] hover:text-[#d4d4d4]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-white/[0.07] my-1" />

                  {/* Toggles / Filters */}
                  <button
                    type="button"
                    onClick={() => setShowAgentModels((v) => !v)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span>Show agent model chip</span>
                    {showAgentModels && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setHideSleepingWorkspaces((v) => !v)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span>Hide sleeping workspaces</span>
                    {hideSleepingWorkspaces && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowHiddenProjects((v) => !v)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span>
                      Show hidden projects{hiddenProjectsCount > 0 ? ` (${hiddenProjectsCount})` : ''}
                    </span>
                    {showHiddenProjects && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                  </button>
                  </div>,
                  document.body,
                )}
            </div>

            {/* 3. Tako Add Project Button (FolderPlus) with AddProjectMenu dropdown */}
            <div ref={addProjectMenuRef} className={`order-2 relative flex items-center transition-opacity ${addProjectMenuOpen ? '' : '[@media(hover:hover)]:opacity-0 group-hover/sidebar-header:opacity-100 focus-within:opacity-100'}`}>
              <TakoTooltip content={t('addProject.menuHeader', 'Add project')}>
                <button {...onCodeIntent(loadAddProjectModal)}
                  type="button"
                  onClick={() => {
                    setOptionsMenuOpen(false);
                    setAddProjectMenuOpen((v) => {
                      void loadAddProjectModal().catch(()=>{});
                      const next = !v;
                      if (next) setAddProjectMenuPos(computeClampedPopoverPos(addProjectMenuRef.current, 240));
                      return next;
                    });
                  }}
                  className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    addProjectMenuOpen
                      ? 'bg-white/[0.1] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:bg-white/[0.06] hover:text-[#f0f0f0]'
                  }`}
                >
                  <FolderPlus className="w-3.5 h-3.5" strokeWidth={2.25} />
                </button>
              </TakoTooltip>

              {addProjectMenuOpen &&
                addProjectMenuPos &&
                createPortal(
                  <div
                    ref={addProjectMenuPortalRef}
                    style={{ top: addProjectMenuPos.top, left: addProjectMenuPos.left }}
                    className="fixed z-[90] w-60 max-w-[calc(100vw-16px)] rounded-[12px] tako-menu p-1 text-xs text-[#e5e5e5] space-y-0.5"
                  >
                  {/* Header row: "Add project" on left + "Local Windows >" host chip on right (AddProjectMenu.tsx) */}
                  <div className="relative flex min-h-[26px] items-center justify-between gap-2 py-0.5 pr-1 pl-2.5">
                    <span className="shrink-0 text-[11px] font-semibold text-[#acacac] select-none">
                      {t('addProject.menuHeader', 'Add project')}
                    </span>

                    <div
                      className="relative"
                      onMouseEnter={() => setAddProjectHostSubOpen(true)}
                      onMouseLeave={() => {
                        setAddProjectHostSubOpen(false);
                        setAddRemoteHostSubOpen(false);
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setAddProjectHostSubOpen((v) => !v)}
                        aria-label={t('addProject.localHost', 'Project host: This computer')}
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                          addProjectHostSubOpen
                            ? 'bg-white/[0.1] text-[#f0f0f0]'
                            : 'text-[#acacac] hover:bg-white/[0.08] hover:text-[#f0f0f0]'
                        }`}
                      >
                        <span className="truncate">{t('addProject.localComputer', 'This computer')}</span>
                        <ChevronRight className="w-3 h-3 shrink-0 opacity-75" />
                      </button>

                      {/* Host Submenu (AddProjectHostSubmenu.tsx) */}
                      {addProjectHostSubOpen && (
                        <div className="absolute right-0 top-full mt-1.5 md:right-auto md:left-full md:top-0 md:mt-0 md:ml-1.5 z-50 w-60 md:w-64 max-w-[calc(100vw-16px)] rounded-[12px] tako-menu tako-submenu-enter-right p-1 text-xs text-[#e5e5e5]">
                          <div className="px-2.5 py-1 text-[11px] font-semibold text-[#acacac]">
                            {t('addProject.projectHostHeader', 'Project host')}
                          </div>
                          <button
                            type="button"
                            onClick={() => setAddProjectHostSubOpen(false)}
                            className="w-full flex items-start gap-2 rounded-lg px-2.5 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
                          >
                            <span className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                              <Circle className="w-2 h-2 fill-current text-[#f0f0f0]" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] leading-4 text-[#f0f0f0]">
                                {t('addProject.localComputer', 'This computer')}
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] leading-4 text-[#acacac]">
                                {t('addProject.thisComputer', 'This computer')}
                              </span>
                            </span>
                          </button>

                          <div className="my-1 border-t border-white/[0.07]" />

                          <div
                            className="relative"
                            onMouseEnter={() => setAddRemoteHostSubOpen(true)}
                            onMouseLeave={() => setAddRemoteHostSubOpen(false)}
                          >
                            <button
                              type="button"
                              onClick={() => setAddRemoteHostSubOpen((v) => !v)}
                              className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                                addRemoteHostSubOpen ? 'bg-white/[0.08]' : 'hover:bg-white/[0.08]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <Plus className="w-[15px] h-[15px] text-[#acacac] shrink-0" />
                                <span className="truncate text-[13px] text-[#f0f0f0]">
                                  {t('addProject.addRemoteHost', 'Add remote host…')}
                                </span>
                              </span>
                              <ChevronRight className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
                            </button>

                            {addRemoteHostSubOpen && (
                              <div className="absolute right-0 top-full mt-1.5 md:right-auto md:left-full md:top-0 md:mt-0 md:ml-1.5 z-50 w-60 md:w-64 max-w-[calc(100vw-16px)] rounded-[12px] tako-menu tako-submenu-enter-right p-1 text-xs text-[#e5e5e5] space-y-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddProjectMenuOpen(false);
                                    openAddProjectRequest({ kind: 'remote-host', mode: 'ssh' });
                                  }}
                                  className="w-full flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
                                >
                                  <span className="text-xs font-medium text-[#f0f0f0]">
                                    {t('addProject.addSshHost', 'Add SSH host')}
                                  </span>
                                  <span className="text-[11px] text-[#acacac]">
                                    {t('addProject.addSshHostDesc', 'Use an existing machine over SSH.')}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddProjectMenuOpen(false);
                                    openAddProjectRequest({ kind: 'remote-host', mode: 'server' });
                                  }}
                                  className="w-full flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
                                >
                                  <span className="text-xs font-medium text-[#f0f0f0]">
                                    {t('addProject.addRemoteServer', 'Add remote server')}
                                  </span>
                                  <span className="text-[11px] text-[#acacac]">
                                    {t('addProject.addRemoteServerDesc', 'Pair with Tako running on another computer.')}
                                  </span>
                                </button>
                                {hostPlatform === 'windows' && <button
                                  type="button"
                                  onClick={() => {
                                    setAddProjectMenuOpen(false);
                                    openAddProjectRequest({ kind: 'remote-host', mode: 'wsl' });
                                  }}
                                  className="w-full flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 hover:bg-white/[0.08] text-left cursor-pointer"
                                >
                                  <span className="text-xs font-medium text-[#f0f0f0]">
                                    {t('addProject.addWslDistro', 'Add WSL distro')}
                                  </span>
                                  <span className="text-[11px] text-[#acacac]">
                                    {t('addProject.addWslDistroDesc', 'Run workspaces inside a WSL 2 distro.')}
                                  </span>
                                </button>}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 1. Browse folder… (focused by default with ↵ shortcut) */}
                  <button
                    type="button"
                    onMouseEnter={() => {
                      setAddProjectHostSubOpen(false);
                      setAddProjectFocusIdx(0);
                    }}
                    onClick={() => void handleBrowseFolderMenuAction()}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                      addProjectFocusIdx === 0
                        ? 'bg-white/[0.08] text-[#f0f0f0]'
                        : 'text-[#e5e5e5] hover:bg-white/[0.08]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FolderOpen className="w-4 h-4 text-[#a3a3a3] shrink-0" />
                      <span className="truncate text-[13px] font-medium">
                        {t('addProject.browseFolderMenu', 'Browse folder…')}
                      </span>
                    </span>
                    <kbd className="text-xs text-[#acacac] font-mono">↵</kbd>
                  </button>

                  {/* 2. Clone from URL… */}
                  <button
                    type="button"
                    onMouseEnter={() => {
                      setAddProjectHostSubOpen(false);
                      setAddProjectFocusIdx(1);
                    }}
                    onClick={() => {
                      setAddProjectMenuOpen(false);
                      openAddProjectRequest({ kind: 'clone' });
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                      addProjectFocusIdx === 1
                        ? 'bg-white/[0.08] text-[#f0f0f0]'
                        : 'text-[#e5e5e5] hover:bg-white/[0.08]'
                    }`}
                  >
                    <Globe className="w-4 h-4 text-[#a3a3a3] shrink-0" />
                    <span className="truncate text-[13px] font-medium">
                      {t('addProject.cloneFromUrlMenu', 'Clone from URL…')}
                    </span>
                  </button>

                  {/* 3. Create new project… */}
                  <button
                    type="button"
                    onMouseEnter={() => {
                      setAddProjectHostSubOpen(false);
                      setAddProjectFocusIdx(2);
                    }}
                    onClick={() => {
                      setAddProjectMenuOpen(false);
                      openAddProjectRequest({ kind: 'create' });
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                      addProjectFocusIdx === 2
                        ? 'bg-white/[0.08] text-[#f0f0f0]'
                        : 'text-[#e5e5e5] hover:bg-white/[0.08]'
                    }`}
                  >
                    <Plus className="w-4 h-4 text-[#a3a3a3] shrink-0" />
                    <span className="truncate text-[13px] font-medium">
                      {t('addProject.createNewProjectMenu', 'Create new project…')}
                    </span>
                  </button>
                  </div>,
                  document.body,
                )}
            </div>

            {/* 4. Tako New Workspace Button (Plus) */}
            <TakoTooltip content={t('sidebar.newWorkspaceShort', 'New workspace (Ctrl+Shift+N)')}>
              <button
                type="button"
                onClick={() => {
                  const targetPid = activeProjectId || projects[0]?.id;
                  if (targetPid) {
                    onRequestCreateWorktree(targetPid);
                  } else {
                    void onNativePickFolder();
                  }
                }}
                className="order-4 flex h-6 w-6 items-center justify-center rounded-md text-[#acacac] hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={2.25} />
              </button>
            </TakoTooltip>
          </div>
        </div>

        {adding && (
          <div className="flex gap-1 pt-0.5">
            <input
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="C:\Projects\MyRepo"
              autoFocus
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#121212] border border-white/[0.1] font-mono text-[11px] text-[#f0f0f0] focus:outline-none focus:border-white/[0.25]"
            />
            <button
              onClick={async () => {
                if (!newPath.trim()) return;
                await onAddProject(newPath.trim());
                setNewPath('');
                setAdding(false);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] font-medium cursor-pointer"
            >
              OK
            </button>
          </div>
        )}
      </div>

      {/* Project -> Worktree Workspace List OR Activity View */}
      <div ref={listViewportRef} className="flex-1 min-h-0 overflow-y-auto px-1 pt-0.5 pb-1.5 space-y-2">
        {agentsViewActive ? (() => {
          type ActivityGroupKey =
            | 'permission'
            | 'failed'
            | 'unconfirmed'
            | 'working'
            | 'monitoring'
            | 'interrupted'
            | 'done';
          interface ActivityThreadItem {
            key: string;
            status: ActivityGroupKey;
            title: string;
            preview: string;
            provider: 'codex' | 'antigravity';
            workspaceName: string;
            projectId?: string | null;
            cwd?: string;
            timestamp: string;
            unread: boolean;
            terminal?: TerminalInfo;
            sessionId?: string;
          }

          const items: ActivityThreadItem[] = [];
          const coveredSessionIds = new Set<string>();
          const coveredCwds = new Set<string>();

          // 1. Live running agent terminals, sorted newest-first (matches Orca: shell exit codes never create fake failed agent rows)
          const candidateTerminals = [...liveBadgeAgentTerminals]
            .sort((a, b) => {
              const ta = Date.parse(a.last_active_at || a.created_at) || 0;
              const tb = Date.parse(b.last_active_at || b.created_at) || 0;
              if (tb !== ta) return tb - ta;
              return a.id.localeCompare(b.id);
            });

          const normalizePreviewCompare = (v: string) =>
            v.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
          const cleanActivityPreview = (
            rawPreview: string,
            titleText: string,
            wsName: string,
            status: ActivityGroupKey,
          ): string => {
            const trimmed = rawPreview.trim();
            if (trimmed) {
              const normPrev = normalizePreviewCompare(trimmed);
              const normTitle = normalizePreviewCompare(titleText);
              const normWs = normalizePreviewCompare(wsName);
              const isDup =
                !normPrev ||
                normPrev === normTitle ||
                normPrev === normWs ||
                (normTitle.length >= 16 &&
                  (normPrev.startsWith(normTitle.slice(0, Math.min(normTitle.length, 40))) ||
                    normTitle.startsWith(normPrev.slice(0, Math.min(normPrev.length, 40)))));
              if (!isDup) return trimmed;
            }
            if (status === 'working') return 'Working';
            if (status === 'monitoring') return 'Monitoring background tasks';
            if (status === 'permission') return 'Waiting for approval';
            if (status === 'unconfirmed') return 'No recent update';
            if (status === 'interrupted') return 'Interrupted';
            return '';
          };

          for (const term of candidateTerminals) {
            const eff = resolveEffectiveAgentState(term);
            const st: ActivityGroupKey =
              eff === 'permission'
                ? 'permission'
                : eff === 'working'
                  ? 'working'
                  : eff === 'monitoring'
                    ? 'monitoring'
                    : eff === 'failed'
                      ? 'failed'
                      : eff === 'unconfirmed'
                        ? 'unconfirmed'
                        : eff === 'interrupted'
                          ? 'interrupted'
                          : 'done';
            const normCwd = normalizePathKey(term.cwd);
            const provider = resolveTerminalProvider(term, accounts)!;
            const matchedSess = terminalActivitySession(term, allSessions, accounts);

            if (term.resumed_session_id) coveredSessionIds.add(term.resumed_session_id);
            if (matchedSess) coveredSessionIds.add(matchedSess.id);
            if (normCwd) coveredCwds.add(normCwd);

            const wtMeta = wtMetaMap[normCwd];
            const wsName =
              matchedSess?.project_name ||
              term.cwd.split(/[\\/]/).filter(Boolean).pop() ||
              term.title;
            const titleText = resolveTerminalDisplayTitle(term.title, matchedSess?.title);
            const preview = cleanActivityPreview(
              term.last_preview || matchedSess?.latest_preview || matchedSess?.latest_user_prompt || '',
              titleText,
              wsName,
              st,
            );

            items.push({
              key: `term:${term.id}`,
              status: st,
              title: titleText,
              preview,
              provider,
              workspaceName: wsName,
              projectId: term.project_id ?? matchedSess?.project_id,
              cwd: term.cwd,
              timestamp: term.last_active_at || term.created_at,
              unread: Boolean(wtMeta?.unread),
              terminal: term,
              sessionId: matchedSess?.id,
            });
          }

          // 2. Recent historical sessions belonging to projects registered in Tako
          const claimedUnreadCwds = new Set<string>(
            items.filter((it) => it.unread && it.cwd).map((it) => normalizePathKey(it.cwd)),
          );
          for (const sess of allSessions) {
            if (coveredSessionIds.has(sess.id)) continue;
            const normCwd = sess.raw_cwd ? normalizePathKey(sess.raw_cwd) : '';
            if (normCwd && coveredCwds.has(normCwd)) continue;
            if (!belongsToRegisteredProject(sess.project_id, normCwd)) continue;
            const wtMeta = normCwd ? wtMetaMap[normCwd] : undefined;
            const wsName =
              sess.project_name ||
              sess.raw_cwd?.split(/[\\/]/).filter(Boolean).pop() ||
              'workspace';
            const titleText =
              unwrapHandoffTitle(sess.title || sess.first_prompt) || sess.native_session_id;
            const isUnread = Boolean(wtMeta?.unread) && Boolean(normCwd) && !claimedUnreadCwds.has(normCwd);
            if (isUnread && normCwd) claimedUnreadCwds.add(normCwd);
            items.push({
              key: `sess:${sess.id}`,
              status: 'done',
              title: titleText,
              preview: cleanActivityPreview(
                sess.latest_preview || sess.latest_user_prompt || '',
                titleText,
                wsName,
                'done',
              ),
              provider: sess.provider === 'antigravity' ? 'antigravity' : 'codex',
              workspaceName: wsName,
              projectId: sess.project_id,
              cwd: sess.raw_cwd,
              timestamp: sess.last_active_at,
              unread: isUnread,
              sessionId: sess.id,
            });
            if (items.length >= 40) break;
          }

          const q = activityFilter.trim().toLowerCase();
          const filtered = items
            .filter((it) => {
              const isClearable =
                it.status === 'done' || it.status === 'failed' || it.status === 'interrupted';
              if (isClearable && clearedActivityKeys[it.key]) return false;
              if (!q) return true;
              return (
                it.title.toLowerCase().includes(q) ||
                it.preview.toLowerCase().includes(q) ||
                it.workspaceName.toLowerCase().includes(q)
              );
            })
            .sort((a, b) => {
              const ta = Date.parse(a.timestamp) || 0;
              const tb = Date.parse(b.timestamp) || 0;
              if (tb !== ta) return tb - ta;
              return a.key.localeCompare(b.key);
            });

          const GROUP_META: { key: ActivityGroupKey; label: string; dot: AgentDotState }[] = [
            { key: 'permission', label: 'WAITING', dot: 'permission' },
            { key: 'failed', label: 'FAILED', dot: 'failed' },
            { key: 'unconfirmed', label: 'UNCONFIRMED', dot: 'unconfirmed' },
            { key: 'working', label: 'WORKING', dot: 'working' },
            { key: 'monitoring', label: 'MONITORING', dot: 'monitoring' },
            { key: 'interrupted', label: 'INTERRUPTED', dot: 'interrupted' },
            { key: 'done', label: 'DONE', dot: 'done' },
          ];

          const groups = GROUP_META.map((g) => ({
            ...g,
            items: filtered.filter((it) => it.status === g.key),
          })).filter((g) => g.items.length > 0);

          const setItemUnread = (item: ActivityThreadItem, unread: boolean) => {
            if (!item.cwd) return;
            const key = normalizePathKey(item.cwd);
            const cur = wtMetaMap[key];
            if (Boolean(cur?.unread) === unread) return;
            const next: WorktreeUIMetaMap = {
              ...wtMetaMap,
              [key]: { ...(cur ?? {}), unread },
            };
            setWtMetaMap(next);
            saveWorktreeMetaMap(next);
          };

          const markItemRead = (item: ActivityThreadItem) => setItemUnread(item, false);
          const markItemUnread = (item: ActivityThreadItem) => setItemUnread(item, true);

          // Resolve the effective selected card key: follow activeWorktreePath when user switches workspace elsewhere
          const explicitlySelected = selectedActivityKey
            ? filtered.find((it) => it.key === selectedActivityKey)
            : undefined;
          const explicitMatchesActive =
            Boolean(explicitlySelected) &&
            (!activeWorktreePath ||
              !explicitlySelected?.cwd ||
              pathsMatch(explicitlySelected.cwd, activeWorktreePath));
          const effectiveSelectedKey = explicitMatchesActive
            ? explicitlySelected!.key
            : (filtered.find(
                (it) => it.cwd && activeWorktreePath && pathsMatch(it.cwd, activeWorktreePath),
              )?.key ?? null);

          const handleSelectActivityItem = (item: ActivityThreadItem) => {
            setSelectedActivityKey(item.key);
            markItemRead(item);
            if (item.terminal) {
              onAttachTerminal(item.terminal);
              return;
            }
            const hasProject =
              Boolean(item.projectId && knownProjectIds.has(item.projectId)) && Boolean(item.cwd);
            if (hasProject && item.projectId && item.cwd) {
              onSelectWorktree(item.projectId, item.cwd);
            }
            if (item.sessionId && hasProject) {
              onRequestResume?.(item.sessionId);
            }
          };

          return (
            <div className="space-y-2">
              {/* Filter input for Activity View */}
              <div className="px-1 pt-0.5 pb-1.5 border-b border-white/[0.07] space-y-1.5">
                <div className="flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#262626]/55 px-2.5 focus-within:border-white/30">
                  <input
                    value={activityFilter}
                    onChange={(e) => setActivityFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && activityFilter) {
                        e.stopPropagation();
                        setActivityFilter('');
                      }
                    }}
                    placeholder={t('sidebar.filterActivityPlaceholder', 'Filter...')}
                    className="flex-1 min-w-0 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#acacac]/70 focus:outline-none"
                  />
                  {activityFilter && (
                    <button
                      type="button"
                      onClick={() => setActivityFilter('')}
                      className="p-0.5 text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>
                {unreadWorkspaceCount > 0 && (
                  <div className="flex items-center justify-end px-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        const next: WorktreeUIMetaMap = { ...wtMetaMap };
                        for (const k of Object.keys(next)) {
                          if (next[k]?.unread) next[k] = { ...next[k], unread: false };
                        }
                        setWtMetaMap(next);
                        saveWorktreeMetaMap(next);
                        notificationStore.markAllRead();
                      }}
                      className="text-[11px] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      {t('notifications.markAllRead', 'Mark all read')}
                    </button>
                  </div>
                )}
              </div>

              {groups.length === 0 ? (
                <div className="py-10 px-3 text-center text-xs text-[#737373]">
                  {q
                    ? t('sidebar.noMatchingActivity', 'No matching activity.')
                    : t('sidebar.noActivityYet', 'No active or recent agents.')}
                </div>
              ) : (
                groups.map((grp) => {
                  const isCollapsed = Boolean(collapsedActivityGroups[grp.key]);
                  return (
                    <div key={grp.key} className="space-y-1">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedActivityGroups((prev) => ({
                            ...prev,
                            [grp.key]: !prev[grp.key],
                          }))
                        }
                        className="group w-full flex h-7 select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[#acacac] hover:bg-white/[0.04] hover:text-[#f0f0f0] transition-colors cursor-pointer"
                      >
                        <ChevronDown
                          className={`size-3 text-[#acacac] group-hover:text-[#f0f0f0] shrink-0 transition-transform duration-150 ${
                            isCollapsed ? '-rotate-90' : ''
                          }`}
                        />
                        <span className="inline-flex size-4 shrink-0 items-center justify-center">
                          <AgentStateDot state={grp.dot} size="sm" />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-[0.05em] text-[#f0f0f0]/80 group-hover:text-[#f0f0f0]">
                          {grp.label}
                        </span>
                        <span className="rounded-full border border-white/[0.1] bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums leading-none text-[#f0f0f0]/80">
                          {grp.items.length}
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="space-y-0.5">
                          {grp.items.map((item) => {
                            const isSelected = effectiveSelectedKey === item.key;
                            return (
                              <div
                                key={item.key}
                                role="listitem"
                                aria-current={isSelected ? 'true' : undefined}
                                onClick={() => handleSelectActivityItem(item)}
                                className={`group relative flex w-full flex-col gap-1 rounded-lg border px-1.5 py-1.5 text-left transition-[background-color,border-color,opacity,box-shadow] duration-200 cursor-pointer ${
                                  isSelected
                                    ? 'bg-[#f0f0f0]/10 border-white/[0.22] shadow-[0_1px_2px_rgba(240,240,240,0.03)]'
                                    : 'border-transparent hover:bg-[#353535]/40'
                                }`}
                              >
                                <div className="flex min-w-0 items-start gap-1.5">
                                  <span className="mt-0.5 inline-flex shrink-0">
                                    <span className="inline-flex size-4 shrink-0 items-center justify-center">
                                      <AgentStateDot state={grp.dot} size="md" />
                                    </span>
                                  </span>
                                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <div className="flex min-w-0 items-start gap-2">
                                      <span
                                        className={`min-w-0 flex-1 text-[13px] leading-5 line-clamp-2 break-words ${
                                          item.unread
                                            ? 'font-semibold text-[#f0f0f0]'
                                            : 'font-medium text-[#f0f0f0]'
                                        }`}
                                      >
                                        {item.title}
                                      </span>
                                      <span className="shrink-0 whitespace-nowrap py-0.5 text-xs font-medium text-[#f0f0f0]/60 tabular-nums">
                                        {formatShortTimeAgo(item.timestamp)}
                                      </span>
                                    </div>

                                    {item.preview && (
                                      <div className="min-w-0 break-words text-[13px] leading-5 text-[#f0f0f0]/80 line-clamp-2">
                                        {item.preview}
                                      </div>
                                    )}

                                    <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5 text-[11px] text-[#acacac]">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        {item.provider === 'antigravity' ? (
                                          <AntigravityIcon className="size-[13px] shrink-0" />
                                        ) : (
                                          <OpenAIIcon className="size-[13px] shrink-0 text-[#d4d4d4]" />
                                        )}
                                        <span className="inline-flex min-w-0 items-center gap-1 truncate rounded bg-white/[0.06] px-1.5 py-[1px] text-[11px] text-[#acacac]">
                                          <Folder className="size-3 shrink-0 opacity-75" />
                                          <span className="truncate">{item.workspaceName}</span>
                                        </span>
                                      </div>

                                      <div className="flex items-center gap-1 shrink-0">
                                        {(item.status === 'done' ||
                                          item.status === 'failed' ||
                                          item.status === 'interrupted') && (
                                          <TakoTooltip
                                            content={t('sidebar.clearNotification', 'Clear notification')}
                                          >
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                markItemRead(item);
                                                setClearedActivityKeys((prev) => ({
                                                  ...prev,
                                                  [item.key]: true,
                                                }));
                                              }}
                                              className="flex size-4 items-center justify-center rounded text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                                            >
                                              <X className="size-[11px]" />
                                            </button>
                                          </TakoTooltip>
                                        )}

                                        <TakoTooltip
                                          content={
                                            item.unread
                                              ? t('sidebar.markThreadRead', 'Mark as read')
                                              : t('sidebar.markThreadUnread', 'Mark as unread')
                                          }
                                        >
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              if (item.unread) {
                                                markItemRead(item);
                                              } else {
                                                markItemUnread(item);
                                              }
                                            }}
                                            className={`flex size-4 items-center justify-center rounded hover:bg-white/[0.08] transition-opacity cursor-pointer ${
                                              item.unread
                                                ? 'opacity-100'
                                                : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[#acacac] hover:text-[#f0f0f0]'
                                            }`}
                                          >
                                            {item.unread ? (
                                              <FilledBellIcon className="size-3 shrink-0 text-amber-500 drop-shadow-sm" />
                                            ) : (
                                              <Bell className="size-[11px] shrink-0" />
                                            )}
                                          </button>
                                        </TakoTooltip>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          );
        })() : !projectsSectionCollapsed ? (
          <>
            {groupedSections.groups.map(([groupName, groupProjects]) => (
              <div key={groupName} className="space-y-1.5 pb-1">
                <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#737373]">
                  {groupName}
                </div>
                {groupProjects.map((p) => {
                  const isDragging = draggingProjectId === p.id;
                  const dropPos =
                    dropTarget?.projectId === p.id && draggingProjectId && draggingProjectId !== p.id
                      ? dropTarget.position
                      : null;
                  return (
                    <div
                      key={p.id}
                      data-project-drag-item={p.id}
                      data-project-drag-group={groupName}
                      onPointerDown={(e) => startProjectPointerDrag(e, p.id)}
                      onClickCapture={(e) => {
                        if (dragSwallowClickRef.current) {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      }}
                      className={`relative transition-opacity ${isDragging ? 'opacity-40' : ''}`}
                    >
                      {dropPos === 'before' && (
                        <div className="pointer-events-none absolute -top-1 left-1 right-1 z-20 flex items-center">
                          <span className="size-1.5 rounded-full bg-[#f0f0f0]" />
                          <span className="h-[2px] flex-1 rounded-full bg-[#f0f0f0]" />
                        </div>
                      )}
                      <ProjectWorkspacesGroup
                        expanded={projectExpanded[p.id] !== false}
                        onExpandedChange={(expanded) => setProjectExpanded((previous) => ({ ...previous, [p.id]: expanded }))}
                        hostPlatform={hostPlatform}
                        project={p}
                        meta={metaMap[p.id] ?? {}}
                        onUpdateMeta={(patch) => updateProjectMeta(p.id, patch)}
                        wtMetaMap={wtMetaMap}
                        onUpdateWtMeta={updateWorktreeMeta}
                        accounts={accounts}
                        isActiveProject={p.id === activeProjectId}
                        activeWorktreePath={activeWorktreePath}
                        filterQuery={searchQuery}
                        terminals={terminals}
                        hideSleepingWorkspaces={hideSleepingWorkspaces}
                        agentDisplayMode={agentDisplayMode}
                        showAgentModels={showAgentModels}
                        onSelectWorktree={onSelectWorktree}
                        onRequestCreateWorktree={onRequestCreateWorktree}
                        onQuickCreateWorkspace={onQuickCreateWorkspace}
                        onQuickStartCodex={onQuickStartCodex}
                        onQuickStartShell={onQuickStartShell}
                        onAttachTerminal={onAttachTerminal}
                        onRequestResume={onRequestResume}
                        onKillTerminal={onKillTerminal}
                        onOpenProjectSettings={(pid) => {
                          onSelectWorktree(pid, p.display_path, p.git_branch);
                          onOpenSettings('general');
                        }}
                        onRemoveProject={handleRemoveProject}
                      />
                      {dropPos === 'after' && (
                        <div className="pointer-events-none absolute -bottom-1 left-1 right-1 z-20 flex items-center">
                          <span className="size-1.5 rounded-full bg-[#f0f0f0]" />
                          <span className="h-[2px] flex-1 rounded-full bg-[#f0f0f0]" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

            {groupedSections.ungrouped.map((p) => {
              const isDragging = draggingProjectId === p.id;
              const dropPos =
                dropTarget?.projectId === p.id && draggingProjectId && draggingProjectId !== p.id
                  ? dropTarget.position
                  : null;
              return (
                <div
                  key={p.id}
                  data-project-drag-item={p.id}
                  data-project-drag-group=""
                  onPointerDown={(e) => startProjectPointerDrag(e, p.id)}
                  onClickCapture={(e) => {
                    if (dragSwallowClickRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                  className={`relative transition-opacity ${isDragging ? 'opacity-40' : ''}`}
                >
                  {dropPos === 'before' && (
                    <div className="pointer-events-none absolute -top-1 left-1 right-1 z-20 flex items-center">
                      <span className="size-1.5 rounded-full bg-[#f0f0f0]" />
                      <span className="h-[2px] flex-1 rounded-full bg-[#f0f0f0]" />
                    </div>
                  )}
                  <ProjectWorkspacesGroup
                    expanded={projectExpanded[p.id] !== false}
                    onExpandedChange={(expanded) => setProjectExpanded((previous) => ({ ...previous, [p.id]: expanded }))}
                    hostPlatform={hostPlatform}
                    project={p}
                    meta={metaMap[p.id] ?? {}}
                    onUpdateMeta={(patch) => updateProjectMeta(p.id, patch)}
                    wtMetaMap={wtMetaMap}
                    onUpdateWtMeta={updateWorktreeMeta}
                    accounts={accounts}
                    isActiveProject={p.id === activeProjectId}
                    activeWorktreePath={activeWorktreePath}
                    filterQuery={searchQuery}
                    terminals={terminals}
                    hideSleepingWorkspaces={hideSleepingWorkspaces}
                    agentDisplayMode={agentDisplayMode}
                    showAgentModels={showAgentModels}
                    onSelectWorktree={onSelectWorktree}
                    onRequestCreateWorktree={onRequestCreateWorktree}
                    onQuickCreateWorkspace={onQuickCreateWorkspace}
                    onQuickStartCodex={onQuickStartCodex}
                    onQuickStartShell={onQuickStartShell}
                    onAttachTerminal={onAttachTerminal}
                    onRequestResume={onRequestResume}
                    onKillTerminal={onKillTerminal}
                    onOpenProjectSettings={(pid) => {
                      onSelectWorktree(pid, p.display_path, p.git_branch);
                      onOpenSettings('general');
                    }}
                    onRemoveProject={handleRemoveProject}
                  />
                  {dropPos === 'after' && (
                    <div className="pointer-events-none absolute -bottom-1 left-1 right-1 z-20 flex items-center">
                      <span className="size-1.5 rounded-full bg-[#f0f0f0]" />
                      <span className="h-[2px] flex-1 rounded-full bg-[#f0f0f0]" />
                    </div>
                  )}
                </div>
              );
            })}

            {draggingProjectId && dragPointerPos && (() => {
              const draggedProj = projects.find((x) => x.id === draggingProjectId);
              if (!draggedProj) return null;
              return (
                <div
                  style={{
                    position: 'fixed',
                    left: dragPointerPos.x + 12,
                    top: dragPointerPos.y - 14,
                  }}
                  className="pointer-events-none z-[99] flex items-center gap-1.5 rounded-md border border-white/[0.16] bg-[#1e1e23]/95 px-2.5 py-1 text-xs font-semibold text-[#f0f0f0] shadow-lg"
                >
                  {renderProjectIcon(metaMap[draggedProj.id]?.icon, true, draggedProj.name, metaMap[draggedProj.id]?.customIcon)}
                  <span className="max-w-[180px] truncate">{draggedProj.name}</span>
                </div>
              );
            })()}
          </>
        ) : null}
      </div>

      {/* Collapsible Hidden Projects Section (only shown when projects are hidden) */}
      {hiddenProjects.length > 0 && !showHiddenProjects && (
        <section className="max-h-[38%] shrink-0 overflow-y-auto border-t border-white/[0.07] px-2 py-1">
          <button
            type="button"
            aria-expanded={hiddenProjectsExpanded}
            onClick={() => setHiddenProjectsExpanded((v) => !v)}
            className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left text-[11px] leading-none text-[#acacac] transition-colors hover:bg-white/[0.06] hover:text-[#e5e5e5] cursor-pointer"
          >
            <ChevronRight
              className={`size-3 shrink-0 transition-transform ${hiddenProjectsExpanded ? 'rotate-90' : ''}`}
            />
            <span className="min-w-0 flex-1 truncate">
              {t('sidebar.hiddenProjectsSection', 'Hidden projects ({{count}})', {
                count: hiddenProjects.length,
              })}
            </span>
          </button>
          {hiddenProjectsExpanded && (
            <ul className="flex flex-col pb-1">
              {hiddenProjects.map((prj) => (
                <li
                  key={prj.id}
                  className="group/hidden-project flex h-7 min-w-0 items-center gap-1.5 rounded-md pl-1.5 pr-0.5 transition-colors hover:bg-white/[0.06]"
                >
                  {renderProjectIcon(metaMap[prj.id]?.icon, false, prj.name, metaMap[prj.id]?.customIcon)}
                  <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 text-[#d4d4d4]">
                    {prj.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => updateProjectMeta(prj.id, { hidden: false })}
                    className="opacity-0 group-hover/hidden-project:opacity-100 focus-visible:opacity-100 px-1.5 py-0.5 rounded text-[11px] text-[#acacac] hover:text-white hover:bg-white/[0.1] transition-opacity cursor-pointer"
                  >
                    {t('sidebar.showProjectBtn', 'Show')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Mobile keeps its direct settings entry; desktop uses the app rail. */}
      <div className="mt-auto shrink-0 px-3 pt-2.5 pb-[max(24px,calc(env(safe-area-inset-bottom)+14px))] border-t border-white/[0.07] flex md:hidden items-center justify-between text-[#acacac]">
        <TakoTooltip content={t('app.settingsTooltip', 'Settings (Ctrl+,)')} side="top">
          <button
            {...onCodeIntent(loadSettingsModal)} onClick={() => onOpenSettings('general')}
            aria-label={t('settings.title', 'Settings')}
            className="p-2 md:p-1.5 rounded-lg md:rounded-md hover:bg-white/[0.06] active:bg-white/[0.1] hover:text-[#f0f0f0] transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4 md:w-3.5 md:h-3.5" />
          </button>
        </TakoTooltip>

        <div className="flex items-center gap-1 md:gap-0.5">
          {activeWorktreePath && (
            <TakoTooltip content={t('sidebar.scrollToActive', 'Scroll to current workspace')} side="top">
              <button
                type="button"
                onClick={scrollToActiveWorkspace}
                className="p-2 md:p-1.5 rounded-lg md:rounded-md hover:bg-white/[0.06] active:bg-white/[0.1] hover:text-[#f0f0f0] transition-colors cursor-pointer"
              >
                <LocateFixed className="w-4 h-4 md:w-3.5 md:h-3.5" />
              </button>
            </TakoTooltip>
          )}
          <TakoTooltip content={t('settings.navAccounts', 'Accounts & Providers')} side="top">
            <button
              {...onCodeIntent(loadSettingsModal)} onClick={() => onOpenSettings('accounts')}
              className="p-2 md:p-1.5 rounded-lg md:rounded-md hover:bg-white/[0.06] active:bg-white/[0.1] hover:text-[#f0f0f0] transition-colors cursor-pointer"
            >
              <Users className="w-4 h-4 md:w-3.5 md:h-3.5" />
            </button>
          </TakoTooltip>
          <TakoTooltip content={t('settings.navRemote', 'Mobile Remote & Pairing')} side="top">
            <button
              {...onCodeIntent(loadSettingsModal)} onClick={() => onOpenSettings('remote')}
              className="p-2 md:p-1.5 rounded-lg md:rounded-md hover:bg-white/[0.06] active:bg-white/[0.1] hover:text-[#f0f0f0] transition-colors cursor-pointer"
            >
              <Smartphone className="w-4 h-4 md:w-3.5 md:h-3.5" />
            </button>
          </TakoTooltip>
        </div>
      </div>

      {/* Tako AddProjectModal (Clone from URL, Create new project, Nested Repo Import, Open as Folder) */}
      {addProjectRequest && <Suspense fallback={null}><AddProjectModal
        request={addProjectRequest}
        onClose={() => setAddProjectRequest(null)}
        onProjectAdded={(prj, grp) => {
          registerAddedProjects(qc, [prj]);
          if (grp) {
            updateProjectMeta(prj.id, { group: grp });
          }
          onSelectWorktree(prj.id, prj.display_path, prj.git_branch);
        }}
        onProjectsBatchAdded={(prjs, grp) => {
          registerAddedProjects(qc, prjs);
          if (grp) {
            setMetaMap((prev) => {
              const next: ProjectUIMetaMap = { ...prev };
              for (const p of prjs) {
                next[p.id] = { ...(next[p.id] ?? {}), group: grp };
              }
              saveProjectMetaMap(next);
              return next;
            });
          }
          if (prjs[0]) {
            onSelectWorktree(prjs[0].id, prjs[0].display_path, prjs[0].git_branch);
          }
        }}
      /></Suspense>}

      {/* Instant In-App Folder Picker for "Browse folder…" */}
      {browsingProjectFolder && <Suspense fallback={null}><FolderPickerModal
        open={browsingProjectFolder}
        title="Select Project Folder"
        onClose={() => setBrowsingProjectFolder(false)}
        onSelect={(picked) => {
          setBrowsingProjectFolder(false);
          if (picked) {
            openAddProjectRequest({ kind: 'picked-path', path: picked });
          }
        }}
      /></Suspense>}
    </div>
  );
};
