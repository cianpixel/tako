import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, Project, TerminalInfo, Worktree } from '../api/client';
import { normalizePathKey, pathsMatch } from '../utils/workspaceNames';
import { showAlert, showConfirm, showPrompt } from './AppDialog';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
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
} from 'lucide-react';

export type ProjectIconKey = 'folder' | 'git' | 'terminal' | 'code' | 'cpu' | 'globe' | 'circle';
export type WorkspaceStatusKey = '' | 'in-progress' | 'review' | 'done';

const PROJECT_ICON_ORDER: { key: ProjectIconKey; label: string }[] = [
  { key: 'folder', label: 'Folder' },
  { key: 'git', label: 'Git Repo' },
  { key: 'code', label: 'Code' },
  { key: 'terminal', label: 'Terminal' },
  { key: 'cpu', label: 'System / AI' },
  { key: 'globe', label: 'Web App' },
  { key: 'circle', label: 'Orca Ring' },
];

const WORKSPACE_STATUS_OPTIONS: { key: WorkspaceStatusKey; label: string; dotClass: string }[] = [
  { key: '', label: 'None (Default)', dotClass: 'bg-[#73737a]' },
  { key: 'in-progress', label: 'In Progress', dotClass: 'bg-amber-400' },
  { key: 'review', label: 'In Review', dotClass: 'bg-sky-400' },
  { key: 'done', label: 'Done', dotClass: 'bg-emerald-400' },
];

export interface ProjectUIMeta {
  icon?: ProjectIconKey;
  group?: string;
  hidden?: boolean;
  showHiddenWorktrees?: boolean;
  hiddenWorktreePaths?: string[];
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
}

function loadWorktreeMetaMap(): WorktreeUIMetaMap {
  try {
    const raw = localStorage.getItem(WORKTREE_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveWorktreeMetaMap(next: WorktreeUIMetaMap) {
  localStorage.setItem(WORKTREE_META_KEY, JSON.stringify(next));
}

function renderProjectIcon(iconKey: ProjectIconKey | undefined, active: boolean) {
  const cls = `w-4 h-4 shrink-0 ${active ? 'text-[#f0f0f0]' : 'text-[#b4b4bb]'}`;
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

interface WorkspaceTreePanelProps {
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
  onKillTerminal: (id: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onNativePickFolder: () => Promise<void>;
  onOpenSettings: (tab?: 'general' | 'terminal' | 'accounts' | 'remote' | 'shortcuts' | 'daemon') => void;
}

type ActiveSubMenu = null | 'status' | 'open-in' | 'accounts' | 'copy' | 'parent' | 'group';

const ProjectWorkspacesGroup: React.FC<{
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
  onSelectWorktree: (projectId: string, wtPath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickCreateWorkspace: (projectId: string) => Promise<void>;
  onQuickStartCodex: (projectId: string, cwd: string, branch?: string, accountId?: string) => void;
  onQuickStartShell: (projectId: string, cwd: string, branch?: string) => void;
  onKillTerminal: (id: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onRemoveProject: (project: Project) => Promise<void>;
}> = ({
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
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickCreateWorkspace,
  onQuickStartCodex,
  onQuickStartShell,
  onKillTerminal,
  onOpenProjectSettings,
  onRemoveProject,
}) => {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(true);
  const [quickBusy, setQuickBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);

  // Worktree right-click context menu state
  const [wtMenu, setWtMenu] = useState<{ wt: Worktree; x: number; y: number } | null>(null);
  const [subMenu, setSubMenu] = useState<ActiveSubMenu>(null);
  const [editModalWt, setEditModalWt] = useState<Worktree | null>(null);
  const [editName, setEditName] = useState('');
  const [editComment, setEditComment] = useState('');
  const wtMenuRef = useRef<HTMLDivElement | null>(null);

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
      if (e.key === 'Escape') setWtMenu(null);
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [wtMenu]);

  const wtQ = useQuery({
    queryKey: ['worktrees', project.id],
    queryFn: () => api.listWorktrees(project.id),
  });

  const rawWorktrees = wtQ.data?.items ?? [];
  const hiddenWTPaths = meta.hiddenWorktreePaths ?? [];
  const visibleWorktrees = meta.showHiddenWorktrees
    ? rawWorktrees
    : rawWorktrees.filter((wt) => wt.is_main || !hiddenWTPaths.some((hp) => pathsMatch(hp, wt.path)));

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

  // Sort pinned workspaces & main worktree first
  const worktrees = [...filteredWorktrees].sort((a, b) => {
    const ma = wtMetaMap[normalizePathKey(a.path)] ?? {};
    const mb = wtMetaMap[normalizePathKey(b.path)] ?? {};
    const pinA = a.is_main || ma.pinned ? 1 : 0;
    const pinB = b.is_main || mb.pinned ? 1 : 0;
    return pinB - pinA;
  });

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
    const wtRunning = terminals.filter((t) => t.status === 'running' && pathsMatch(t.cwd, wt.path));
    for (const t of wtRunning) {
      onKillTerminal(t.id);
    }
    onUpdateWtMeta(wt.path, { sleeping: true });
    setWtMenu(null);
  };

  const handleRemoveWT = async (wt: Worktree) => {
    setWtMenu(null);
    if (wt.is_main) return;
    const wtRunning = terminals.filter((t) => t.status === 'running' && pathsMatch(t.cwd, wt.path));
    const msg =
      wtRunning.length > 0
        ? `Workspace "${wt.branch || wt.name}" đang có ${wtRunning.length} terminal đang chạy. Xóa worktree này và kết thúc các terminal bên trong?`
        : `Xóa Git Worktree nhánh "${wt.branch || wt.name}" tại:\n${wt.path}`;
    const ok = await showConfirm({
      title: `Delete Worktree "${wt.branch || wt.name}"?`,
      description: msg,
      confirmLabel: 'Delete Worktree',
      danger: true,
    });
    if (!ok) return;
    try {
      for (const t of wtRunning) {
        await api.killTerminal(t.id).catch(() => {});
      }
      await api.removeWorktree(project.id, wt.path, false);
      qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
      qc.invalidateQueries({ queryKey: ['terminals'] });
      if (pathsMatch(activeWorktreePath, wt.path)) {
        onSelectWorktree(project.id, project.display_path, project.git_branch);
      }
    } catch (err: any) {
      if (err.code === 'WORKTREE_DIRTY') {
        const forceOk = await showConfirm({
          title: 'Worktree có thay đổi chưa commit',
          description: 'Worktree này đang có file đã sửa hoặc chưa commit. Bạn có chắc chắn muốn Force Delete không?',
          confirmLabel: 'Force Delete',
          danger: true,
        });
        if (forceOk) {
          await api.removeWorktree(project.id, wt.path, true);
          qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
          if (pathsMatch(activeWorktreePath, wt.path)) {
            onSelectWorktree(project.id, project.display_path, project.git_branch);
          }
        }
      } else {
        await showAlert({
          title: 'Không thể xóa Worktree',
          description: err.message || 'Đã xảy ra lỗi khi xóa worktree.',
        });
      }
    }
  };

  const openEditDetails = (wt: Worktree) => {
    const wm = wtMetaMap[normalizePathKey(wt.path)] ?? {};
    setEditName(wm.displayName || (wt.is_main ? wt.branch || 'main' : wt.name || wt.branch));
    setEditComment(wm.comment || '');
    setEditModalWt(wt);
    setWtMenu(null);
  };

  const codexAccounts = accounts.filter((a) => a.provider === 'codex');

  return (
    <div className="space-y-1 relative">
      {/* Orca-Style Project Section Header */}
      <div
        onClick={() => setExpanded((v) => !v)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenuOpen((v) => !v);
        }}
        className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md cursor-pointer text-[#e5e5e5] hover:text-white hover:bg-white/[0.04] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {renderProjectIcon(meta.icon, isActiveProject)}
          <span className="font-semibold tracking-tight truncate text-[13px] text-[#f4f4f5]">
            {project.name}
          </span>
          <GitBranch className="w-3 h-3 text-[#73737a] shrink-0" />
          {meta.hidden && (
            <span className="text-[9px] px-1 rounded bg-white/[0.06] text-[#8a8a90]">hidden</span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <span className="p-0.5 text-[#737373] group-hover:text-[#c4c4c4]">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>

          <button
            ref={menuBtnRef}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
            title="Project Options"
            className={`p-1 rounded hover:bg-white/[0.08] text-[#8a8a90] hover:text-[#f0f0f0] transition-opacity cursor-pointer ${
              menuOpen ? 'opacity-100 bg-white/[0.08] text-[#f0f0f0]' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          <button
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
            title="New Workspace in this Project (Shift+Click để tạo nhanh 1-click kèm Codex)"
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/[0.08] text-[#8a8a90] hover:text-[#f0f0f0] transition-opacity cursor-pointer"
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
          className="absolute left-2 right-2 top-8 z-40 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 text-xs text-[#e5e5e5] space-y-0.5"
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
              <div className="grid grid-cols-7 gap-1 px-2 py-1.5 mt-0.5 rounded-lg bg-[#111113] border border-white/[0.06]">
                {PROJECT_ICON_ORDER.map((ic) => (
                  <button
                    key={ic.key}
                    onClick={() => {
                      onUpdateMeta({ icon: ic.key });
                      setMenuOpen(false);
                    }}
                    title={ic.label}
                    className={`p-1.5 rounded-md flex items-center justify-center hover:bg-white/[0.1] cursor-pointer ${
                      (meta.icon || 'folder') === ic.key ? 'bg-white/[0.12] text-white' : 'text-[#8a8a90]'
                    }`}
                  >
                    {renderProjectIcon(ic.key, (meta.icon || 'folder') === ic.key)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={() => {
              onUpdateMeta({ showHiddenWorktrees: !meta.showHiddenWorktrees });
              setMenuOpen(false);
            }}
            className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <Eye className="w-3.5 h-3.5 text-[#a3a3a3]" />
              <span>{meta.showHiddenWorktrees ? 'Hide hidden worktrees' : 'Show hidden worktrees'}</span>
            </span>
            {hiddenWTPaths.length > 0 && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/[0.07] text-[#a3a3a3] font-mono">
                {hiddenWTPaths.length}
              </span>
            )}
          </button>

          <button
            onClick={async () => {
              setMenuOpen(false);
              const nextGroup = await showPrompt({
                title: 'Project Group',
                description: `Nhập tên Group cho project "${project.name}" (bỏ trống để gỡ khỏi group):`,
                defaultValue: meta.group || '',
                placeholder: 'Ví dụ: Core, Client, Experiments...',
                confirmLabel: 'Lưu Group',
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

      {/* Orca-Style Workspace Cards (Right-click opens full Orca Worktree Context Menu!) */}
      {expanded && (
        <div className="space-y-1 pl-2.5 pr-0.5">
          {worktrees.map((wt) => {
            const wtKey = normalizePathKey(wt.path);
            const wm = wtMetaMap[wtKey] ?? {};
            const isSelected =
              isActiveProject &&
              (pathsMatch(wt.path, activeWorktreePath) || (!activeWorktreePath && wt.is_main));
            const isHiddenWT = hiddenWTPaths.some((hp) => pathsMatch(hp, wt.path));
            const wtTerminals = terminals.filter((t) => pathsMatch(t.cwd, wt.path));
            const runningTerms = wtTerminals.filter((t) => t.status === 'running');
            const latestTerm = runningTerms[runningTerms.length - 1] ?? wtTerminals[wtTerminals.length - 1];
            const isCodexActive = runningTerms.some(
              (t) => t.command?.includes('codex') || t.title.toLowerCase().includes('codex'),
            );
            const statusDef = WORKSPACE_STATUS_OPTIONS.find((s) => s.key === (wm.status || ''));
            const cardTitle = wm.displayName || (wt.is_main ? wt.branch || 'main' : wt.name || wt.branch);
            const isPinned = wt.is_main || wm.pinned;

            return (
              <div
                key={wt.path}
                onClick={() => {
                  if (wm.unread) onUpdateWtMeta(wt.path, { unread: false });
                  if (wm.sleeping) onUpdateWtMeta(wt.path, { sleeping: false });
                  onSelectWorktree(project.id, wt.path, wt.branch);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const y = Math.min(e.clientY, Math.max(20, window.innerHeight - 440));
                  const x = Math.min(e.clientX, Math.max(20, window.innerWidth - 260));
                  setWtMenu({ wt, x, y });
                  setSubMenu(null);
                }}
                className={`group relative flex flex-col gap-0.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors border ${
                  isSelected
                    ? 'bg-[#222225] border-white/[0.08] text-[#e5e5e5]'
                    : 'bg-transparent border-transparent text-[#9e9ea6] hover:bg-white/[0.035] hover:text-[#d4d4d8]'
                } ${isHiddenWT || wm.sleeping ? 'opacity-60' : ''}`}
              >
                {/* Line 1: Status Dot + Workspace Name + Badges + Hover Actions */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        wm.unread
                          ? 'bg-sky-400'
                          : runningTerms.length > 0
                            ? 'bg-emerald-400'
                            : wm.status && statusDef
                              ? statusDef.dotClass
                              : isSelected
                                ? 'bg-emerald-500/80'
                                : 'bg-[#52525b]'
                      }`}
                    />
                    <span
                      className={`truncate text-[12px] ${
                        isSelected || wm.unread
                          ? 'font-medium text-[#e5e5e5]'
                          : 'font-normal text-[#a1a1aa] group-hover:text-[#d4d4d8]'
                      }`}
                    >
                      {cardTitle}
                    </span>
                    {wt.is_main && (
                      <span className="text-[10px] px-1.5 py-0 rounded bg-white/[0.06] text-[#9e9e9e] font-normal">
                        primary
                      </span>
                    )}
                    {wm.status && statusDef && (
                      <span className="text-[9px] px-1.5 py-0 rounded bg-white/[0.05] text-[#c4c4c4]">
                        {statusDef.label}
                      </span>
                    )}
                    {wm.muted && <BellOff className="w-2.5 h-2.5 text-[#636369] shrink-0" />}
                    {wm.sleeping && <Moon className="w-2.5 h-2.5 text-[#73737a] shrink-0" />}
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
                        onQuickStartCodex(project.id, wt.path, wt.branch, wm.accountId);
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
                          if (!wt.is_main) {
                            e.stopPropagation();
                            onUpdateWtMeta(wt.path, { pinned: false });
                          }
                        }}
                        className="w-3 h-3 text-[#636369] ml-0.5 rotate-45"
                      />
                    ) : (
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
                    )}
                  </div>
                </div>

                {/* Line 2: Git Branch Subtitle or Comment */}
                {((!wt.is_main && cardTitle !== wt.branch) || wm.comment || runningTerms.length > 1) && (
                  <div className="flex items-center justify-between gap-2 pl-3.5 text-[11px] text-[#73737a] font-mono">
                    <span className="truncate">{wm.comment ? `${wt.branch} · ${wm.comment}` : wt.branch || 'main'}</span>
                    {runningTerms.length > 1 && (
                      <span className="text-[10px] text-[#8a8a90] font-sans">{runningTerms.length} tabs</span>
                    )}
                  </div>
                )}

                {/* Line 3: Active Agent / Terminal Session Preview */}
                {latestTerm && (
                  <div className="flex items-center justify-between gap-2 pl-3.5 pt-0.5 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0 text-[#94949a]">
                      {isCodexActive ? (
                        <OpenAIIcon className="w-3 h-3 text-[#d4d4d8] shrink-0" />
                      ) : latestTerm.command?.includes('agy') || latestTerm.title.toLowerCase().includes('agy') ? (
                        <AntigravityIcon className="w-3 h-3 shrink-0" />
                      ) : (
                        <TerminalIcon className="w-3 h-3 text-[#8a8a90] shrink-0" />
                      )}
                      <span className="truncate">{latestTerm.title}</span>
                    </div>
                    <span className="text-[10px] text-[#696970] shrink-0">
                      {latestTerm.status === 'running' ? 'now' : 'exited'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Orca-Style Worktree Right-Click Context Menu (14 items matching screenshot) */}
      {wtMenu && (
        <div
          ref={wtMenuRef}
          style={{ top: wtMenu.y, left: wtMenu.x }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 text-xs text-[#e5e5e5] space-y-0.5 select-none"
        >
          {(() => {
            const targetWt = wtMenu.wt;
            const wm = wtMetaMap[normalizePathKey(targetWt.path)] ?? {};
            return (
              <>
                {/* Group 1: Sleep, Mark Unread, Mute Notifications, Delete Worktree, Remove Project */}
                <button
                  onClick={() => handleSleepWorktree(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Moon className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{wm.sleeping ? 'Wake Workspace' : 'Sleep'}</span>
                </button>

                <button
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

                <button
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

                <button
                  disabled={targetWt.is_main}
                  onClick={() => void handleRemoveWT(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-red-500/15 disabled:opacity-35 disabled:hover:bg-transparent text-red-400 text-left cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-400" />
                  <span>Delete Worktree</span>
                </button>

                <button
                  onClick={async () => {
                    setWtMenu(null);
                    await onRemoveProject(project);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-red-500/15 text-red-400 text-left cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-400" />
                  <span>Remove Project from Tako</span>
                </button>

                <div className="my-1 border-t border-white/[0.07]" />

                {/* Group 2: Edit Details..., Pin, Move to Status > */}
                <button
                  onClick={() => openEditDetails(targetWt)}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>Edit Details…</span>
                </button>

                <button
                  onClick={() => {
                    if (!targetWt.is_main) {
                      onUpdateWtMeta(targetWt.path, { pinned: !wm.pinned });
                    }
                    setWtMenu(null);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <Pin className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>{targetWt.is_main || wm.pinned ? 'Unpin' : 'Pin'}</span>
                </button>

                {/* Submenu: Move to Status > */}
                <div className="relative" onMouseEnter={() => setSubMenu('status')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'status' ? null : 'status'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Kanban className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Move to Status</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'status' && (
                    <div className="absolute left-full top-0 ml-1 w-44 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      {WORKSPACE_STATUS_OPTIONS.map((st) => (
                        <button
                          key={st.label}
                          onClick={() => {
                            onUpdateWtMeta(targetWt.path, { status: st.key });
                            setWtMenu(null);
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full ${st.dotClass}`} />
                            <span>{st.label}</span>
                          </span>
                          {(wm.status || '') === st.key && <Check className="w-3 h-3 text-[#f0f0f0]" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="my-1 border-t border-white/[0.07]" />

                {/* Group 3: Hand to bot... (Start Codex Agent in this worktree) */}
                <button
                  onClick={() => {
                    setWtMenu(null);
                    onQuickStartCodex(project.id, targetWt.path, targetWt.branch, wm.accountId);
                  }}
                  onMouseEnter={() => setSubMenu(null)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                >
                  <OpenAIIcon className="w-3.5 h-3.5 text-[#d4d4d8]" />
                  <span>Hand to Agent (Codex)…</span>
                </button>

                <div className="my-1 border-t border-white/[0.07]" />

                {/* Group 4: Open in >, Agent accounts >, Copy >, Parent & Children >, Project Group > */}
                {/* Submenu: Open in > */}
                <div className="relative" onMouseEnter={() => setSubMenu('open-in')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'open-in' ? null : 'open-in'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <FolderOpen className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Open in</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'open-in' && (
                    <div className="absolute left-full top-0 ml-1 w-48 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      {(
                        [
                          { app: 'explorer', label: 'File Explorer' },
                          { app: 'terminal', label: 'Windows Terminal' },
                          { app: 'vscode', label: 'VS Code' },
                          { app: 'cursor', label: 'Cursor' },
                          { app: 'powershell', label: 'External PowerShell' },
                        ] as const
                      ).map((item) => (
                        <button
                          key={item.app}
                          onClick={() => {
                            setWtMenu(null);
                            void api.openExternalTerminal(
                              targetWt.path,
                              wm.accountId || project.default_codex_account_id || undefined,
                              item.app,
                            );
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Submenu: Agent accounts > */}
                <div className="relative" onMouseEnter={() => setSubMenu('accounts')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'accounts' ? null : 'accounts'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <OpenAIIcon className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Agent accounts</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'accounts' && (
                    <div className="absolute left-full top-0 ml-1 w-60 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      <div className="px-2 py-1 text-[10px] uppercase text-[#73737a]">Codex Account for Workspace</div>
                      <button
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
                        <button
                          key={acc.id}
                          onClick={() => {
                            onUpdateWtMeta(targetWt.path, { accountId: acc.id });
                            setWtMenu(null);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[#f0f0f0]">{acc.display_name}</div>
                            {acc.email && (
                              <div className="text-[10px] text-[#8a8a90] truncate">
                                {acc.email} {acc.plan_label ? `· ${acc.plan_label}` : ''}
                              </div>
                            )}
                          </div>
                          {wm.accountId === acc.id && <Check className="w-3 h-3 text-[#f0f0f0] shrink-0" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Submenu: Copy > */}
                <div className="relative" onMouseEnter={() => setSubMenu('copy')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'copy' ? null : 'copy'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <Copy className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Copy</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'copy' && (
                    <div className="absolute left-full top-0 ml-1 w-48 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(targetWt.path);
                          setWtMenu(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Copy Worktree Path
                      </button>
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(targetWt.branch || targetWt.name);
                          setWtMenu(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Copy Branch Name
                      </button>
                      {targetWt.head && (
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(targetWt.head!);
                            setWtMenu(null);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                        >
                          Copy HEAD SHA ({targetWt.head})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Submenu: Parent & Children > */}
                <div className="relative" onMouseEnter={() => setSubMenu('parent')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'parent' ? null : 'parent'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <GitBranch className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Parent &amp; Children</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'parent' && (
                    <div className="absolute left-full top-0 ml-1 w-52 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      <button
                        onClick={() => {
                          setWtMenu(null);
                          onRequestCreateWorktree(project.id);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        Create Child Worktree…
                      </button>
                      {!targetWt.is_main && (
                        <button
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
                      )}
                    </div>
                  )}
                </div>

                {/* Submenu: Project Group > */}
                <div className="relative" onMouseEnter={() => setSubMenu('group')}>
                  <button
                    onClick={() => setSubMenu((s) => (s === 'group' ? null : 'group'))}
                    className="w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      <FolderPlus className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>Project Group</span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#73737a]" />
                  </button>
                  {subMenu === 'group' && (
                    <div className="absolute left-full top-0 ml-1 w-48 rounded-xl border border-white/[0.09] bg-[#18181b] shadow-2xl p-1.5 space-y-0.5">
                      <button
                        onClick={async () => {
                          setWtMenu(null);
                          const g = await showPrompt({
                            title: 'Project Group',
                            description: `Đặt tên Group cho project "${project.name}":`,
                            defaultValue: meta.group || '',
                            placeholder: 'Ví dụ: Core, Client...',
                            confirmLabel: 'Lưu Group',
                            allowEmpty: true,
                          });
                          if (g !== null) onUpdateMeta({ group: g.trim() || undefined });
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] cursor-pointer"
                      >
                        {meta.group ? `Move Group (${meta.group})…` : 'New Group from Project…'}
                      </button>
                      {meta.group && (
                        <button
                          onClick={() => {
                            setWtMenu(null);
                            onUpdateMeta({ group: undefined });
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-red-400 cursor-pointer"
                        >
                          Remove from Group
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* Edit Workspace Details Modal (Orca "Edit Details...") */}
      {editModalWt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          onClick={() => setEditModalWt(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/[0.09] bg-[#141416] shadow-2xl p-5 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#f0f0f0]">Edit Workspace Details</h3>
              <span className="font-mono text-[11px] text-[#73737a]">{editModalWt.branch}</span>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[#c4c4c4] font-medium">Display Name</label>
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                autoFocus
                className="w-full px-3 py-2 rounded-lg bg-[#0e0e10] border border-white/[0.09] text-[#f0f0f0] focus:outline-none focus:border-white/[0.22]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[#c4c4c4] font-medium">Note / Comment</label>
              <input
                value={editComment}
                onChange={(e) => setEditComment(e.target.value)}
                placeholder="Ghi chú ngắn cho workspace này..."
                className="w-full px-3 py-2 rounded-lg bg-[#0e0e10] border border-white/[0.09] text-[#f0f0f0] focus:outline-none focus:border-white/[0.22]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditModalWt(null)}
                className="px-3 py-1.5 rounded-lg border border-white/[0.08] text-[#c4c4c4] hover:bg-white/[0.05] cursor-pointer"
              >
                Cancel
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
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const WorkspaceTreePanel: React.FC<WorkspaceTreePanelProps> = ({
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
  onKillTerminal,
  onAddProject,
  onNativePickFolder,
  onOpenSettings,
}) => {
  const qc = useQueryClient();
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [metaMap, setMetaMap] = useState<ProjectUIMetaMap>(() => loadProjectMetaMap());
  const [wtMetaMap, setWtMetaMap] = useState<WorktreeUIMetaMap>(() => loadWorktreeMetaMap());
  const [showHiddenProjects, setShowHiddenProjects] = useState(false);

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
      title: `Remove "${project.name}" from Tako?`,
      description: `Dự án sẽ được gỡ khỏi danh sách Tako.\nMã nguồn và các file trên ổ đĩa tại ${project.display_path} hoàn toàn KHÔNG bị xóa.`,
      confirmLabel: 'Remove Project',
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
        title: 'Không thể gỡ Project',
        description: err.message || 'Đã xảy ra lỗi khi gỡ Project khỏi Tako.',
      });
    }
  };

  const hiddenProjectsCount = projects.filter((p) => metaMap[p.id]?.hidden).length;
  const visibleProjects = showHiddenProjects
    ? projects
    : projects.filter((p) => !metaMap[p.id]?.hidden);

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

  const detachedRunningTerminals = terminals.filter(
    (t) => t.status === 'running' && !openTabIds.has(t.id),
  );

  const accounts = accountsQ.data?.items ?? [];

  return (
    <div className="flex flex-col h-full text-xs select-none bg-[#141416]">
      {/* Orca-Style Search Input + Projects Header */}
      <div className="shrink-0 p-2.5 space-y-2.5 border-b border-white/[0.06]">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#737373] absolute left-2.5 top-2" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search"
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#1c1c1f] border border-white/[0.07] text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.18]"
          />
        </div>

        <div className="flex items-center justify-between px-1 pt-0.5">
          <span className="text-[11px] font-medium text-[#8a8a90] flex items-center gap-1">
            <ChevronDown className="w-3 h-3 text-[#696969]" />
            Projects
          </span>
          <div className="flex items-center gap-0.5">
            {hiddenProjectsCount > 0 && (
              <button
                onClick={() => setShowHiddenProjects((v) => !v)}
                title={showHiddenProjects ? 'Ẩn các Project đã Hide' : `Hiện ${hiddenProjectsCount} Project đang ẩn`}
                className={`px-1.5 py-0.5 rounded text-[10px] flex items-center gap-1 cursor-pointer ${
                  showHiddenProjects ? 'bg-white/[0.1] text-[#f0f0f0]' : 'text-[#737373] hover:text-[#c4c4c4]'
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>{hiddenProjectsCount}</span>
              </button>
            )}
            {hasNativePicker && (
              <button
                onClick={onNativePickFolder}
                title="Chọn thư mục Project bằng Windows Dialog"
                className="p-1 rounded hover:bg-white/[0.06] text-[#8a8a90] hover:text-[#f0f0f0] cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              onClick={() => setAdding((v) => !v)}
              title="Add Project Repository"
              className="p-1 rounded hover:bg-white/[0.06] text-[#8a8a90] hover:text-[#f0f0f0] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {activeProjectId && (
              <button
                onClick={() => onRequestCreateWorktree(activeProjectId)}
                title="New Workspace / Git Worktree (Ctrl+Shift+N)"
                className="ml-0.5 px-2 py-0.5 rounded-md bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.07] text-[#e5e5e5] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
              >
                <GitBranch className="w-3 h-3 text-[#a3a3a3]" /> New WS
              </button>
            )}
          </div>
        </div>

        {adding && (
          <div className="flex gap-1 pt-0.5">
            <input
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="C:\Projects\MyRepo"
              autoFocus
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.1] font-mono text-[11px] text-[#f0f0f0] focus:outline-none focus:border-white/[0.25]"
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

      {/* Project -> Worktree Workspace List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5">
        {groupedSections.groups.map(([groupName, groupProjects]) => (
          <div key={groupName} className="space-y-1.5 pb-1">
            <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#696970]">
              {groupName}
            </div>
            {groupProjects.map((p) => (
              <ProjectWorkspacesGroup
                key={p.id}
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
                onSelectWorktree={onSelectWorktree}
                onRequestCreateWorktree={onRequestCreateWorktree}
                onQuickCreateWorkspace={onQuickCreateWorkspace}
                onQuickStartCodex={onQuickStartCodex}
                onQuickStartShell={onQuickStartShell}
                onKillTerminal={onKillTerminal}
                onOpenProjectSettings={(pid) => {
                  onSelectWorktree(pid, p.display_path, p.git_branch);
                  onOpenSettings('general');
                }}
                onRemoveProject={handleRemoveProject}
              />
            ))}
          </div>
        ))}

        {groupedSections.ungrouped.map((p) => (
          <ProjectWorkspacesGroup
            key={p.id}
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
            onSelectWorktree={onSelectWorktree}
            onRequestCreateWorktree={onRequestCreateWorktree}
            onQuickCreateWorkspace={onQuickCreateWorkspace}
            onQuickStartCodex={onQuickStartCodex}
            onQuickStartShell={onQuickStartShell}
            onKillTerminal={onKillTerminal}
            onOpenProjectSettings={(pid) => {
              onSelectWorktree(pid, p.display_path, p.git_branch);
              onOpenSettings('general');
            }}
            onRemoveProject={handleRemoveProject}
          />
        ))}
      </div>

      {/* Detached Background Terminals */}
      {detachedRunningTerminals.length > 0 && (
        <div className="shrink-0 border-t border-white/[0.07] bg-[#101012] p-2.5 space-y-1.5 max-h-40 overflow-y-auto">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-[#a3a3a3] flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              Đang chạy ẩn ({detachedRunningTerminals.length})
            </span>
          </div>
          {detachedRunningTerminals.map((t) => (
            <div
              key={t.id}
              onClick={() => onAttachTerminal(t)}
              className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-[#e5e5e5]">{t.title}</span>
                </div>
                <div className="text-[10px] font-mono text-[#737373] truncate">{t.cwd}</div>
              </div>
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  const ok = await showConfirm({
                    title: `Dừng tiến trình "${t.title}"?`,
                    description: `Tiến trình chạy nền tại ${t.cwd} sẽ bị kết thúc (Kill Job Object).`,
                    confirmLabel: 'Kill Process',
                    danger: true,
                  });
                  if (ok) onKillTerminal(t.id);
                }}
                title="Kill terminal"
                className="opacity-0 group-hover:opacity-100 p-1 text-[#737373] hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Orca-Style Bottom Sidebar Toolbar: Settings, Accounts, Mobile Remote */}
      <div className="shrink-0 h-9 px-2 border-t border-white/[0.06] bg-[#111113] flex items-center justify-between text-[#8a8a90]">
        <button
          onClick={() => onOpenSettings('general')}
          title="Cài đặt (Settings — Ctrl+,)"
          className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="text-[11px] font-medium">Settings</span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            onClick={() => onOpenSettings('accounts')}
            title="Quản lý Accounts & Providers (CODEX_HOME / AGY)"
            className="p-1.5 rounded-md hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onOpenSettings('remote')}
            title="Mobile Remote Pairing"
            className="p-1.5 rounded-md hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
