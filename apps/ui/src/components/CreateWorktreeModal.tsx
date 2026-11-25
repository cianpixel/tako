import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, Project, Worktree } from '../api/client';
import { loadSettings } from '../utils/settings';
import { slugifyBranchName, suggestWorkspaceName } from '../utils/workspaceNames';
import { Dices, Folder, GitBranch, Plus, Sparkles, Terminal as TerminalIcon, X } from 'lucide-react';

export type WorkspaceLaunchMode = 'codex' | 'shell' | 'none';

export interface WorkspaceCreatedAction {
  projectId: string;
  worktree: Worktree;
  launchMode: WorkspaceLaunchMode;
  accountId?: string;
}

interface CreateWorktreeModalProps {
  projectId: string | null;
  projects: Project[];
  accounts: Account[];
  onClose: () => void;
  onCreated: (action: WorkspaceCreatedAction) => void;
}

export const CreateWorktreeModal: React.FC<CreateWorktreeModalProps> = ({
  projectId,
  projects,
  accounts,
  onClose,
  onCreated,
}) => {
  const qc = useQueryClient();
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projectId || '');
  const [branchInput, setBranchInput] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [launchMode, setLaunchMode] = useState<WorkspaceLaunchMode>(() => loadSettings().defaultLaunchAgent);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (projectId) {
      setSelectedProjectId(projectId);
      const prj = projects.find((p) => p.id === projectId);
      setSelectedAccountId(prj?.default_codex_account_id ?? '');
      setLaunchMode(loadSettings().defaultLaunchAgent);
      setBranchInput('');
      setBaseBranch('');
      setErr(null);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [projectId, projects]);

  const activeProject = projects.find((p) => p.id === selectedProjectId);

  const worktreesQ = useQuery({
    queryKey: ['worktrees', selectedProjectId],
    queryFn: () => api.listWorktrees(selectedProjectId),
    enabled: !!selectedProjectId,
  });

  const branchesQ = useQuery({
    queryKey: ['branches', selectedProjectId],
    queryFn: () => api.listBranches(selectedProjectId),
    enabled: !!selectedProjectId,
  });

  const [randomSeed, setRandomSeed] = useState(0);
  const suggestedName = useMemo(() => {
    void randomSeed;
    return suggestWorkspaceName(worktreesQ.data?.items ?? [], branchesQ.data?.items ?? []);
  }, [worktreesQ.data, branchesQ.data, randomSeed]);

  if (!projectId) return null;

  const effectiveBranch = slugifyBranchName(branchInput) || suggestedName;
  const existingBranches = branchesQ.data?.items ?? [];
  const isExistingBranch = existingBranches.some((b) => b.toLowerCase() === effectiveBranch.toLowerCase());
  const existingWorktreeForBranch = (worktreesQ.data?.items ?? []).find(
    (wt) => wt.branch && wt.branch.toLowerCase() === effectiveBranch.toLowerCase(),
  );
  const codexAccounts = accounts.filter((a) => a.provider === 'codex');

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedProjectId || !effectiveBranch) return;

    // If a worktree already exists for this branch, simply jump straight to it!
    if (existingWorktreeForBranch) {
      onCreated({
        projectId: selectedProjectId,
        worktree: existingWorktreeForBranch,
        launchMode,
        accountId: selectedAccountId || undefined,
      });
      onClose();
      return;
    }

    setBusy(true);
    setErr(null);
    try {
      const wt = await api.createWorktree(selectedProjectId, {
        branch: effectiveBranch,
        base_branch: baseBranch || undefined,
      });
      qc.invalidateQueries({ queryKey: ['worktrees', selectedProjectId] });
      qc.invalidateQueries({ queryKey: ['branches', selectedProjectId] });
      onCreated({
        projectId: selectedProjectId,
        worktree: wt,
        launchMode,
        accountId: selectedAccountId || undefined,
      });
      setBranchInput('');
      onClose();
    } catch (e: any) {
      setErr(e.message || 'Tạo Workspace (Worktree) thất bại');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/40">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              <GitBranch className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">New Workspace (Git Worktree)</h2>
              <p className="text-[11px] text-zinc-400">
                Mỗi Workspace là một Git Worktree độc lập với cụm tab terminal riêng
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {/* 1. Project & Base Branch Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-zinc-400 font-medium mb-1">Project</label>
              <div className="relative">
                <select
                  value={selectedProjectId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setSelectedProjectId(pid);
                    const prj = projects.find((p) => p.id === pid);
                    setSelectedAccountId(prj?.default_codex_account_id ?? '');
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 font-medium focus:outline-none focus:border-emerald-500"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-zinc-400 font-medium mb-1">Tách từ nhánh gốc (Base ref)</label>
              <select
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                disabled={isExistingBranch}
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 font-mono disabled:opacity-40 focus:outline-none focus:border-emerald-500"
              >
                <option value="">HEAD ({activeProject?.git_branch || 'main'})</option>
                {existingBranches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 2. Workspace / Branch Name with Orca-style Auto-Suggestion */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-zinc-300 font-medium">
                Tên Workspace / Nhánh <span className="text-zinc-500 font-normal">[Tùy chọn — bỏ trống tự lấy tên gợi ý]</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setBranchInput('');
                  setRandomSeed((s) => s + 1);
                }}
                title="Đổi tên gợi ý ngẫu nhiên"
                className="text-[11px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
              >
                <Dices className="w-3 h-3" /> Gợi ý: <span className="font-mono">{suggestedName}</span>
              </button>
            </div>

            <div className="relative flex items-center">
              <input
                ref={inputRef}
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                placeholder={suggestedName}
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500"
              />
            </div>

            {/* Branch preview pill */}
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-zinc-400">
              <span className="flex items-center gap-1.5">
                <Folder className="w-3 h-3 text-zinc-500" />
                Worktree: <code className="text-emerald-300 font-mono">{effectiveBranch}</code>
              </span>
              {existingWorktreeForBranch ? (
                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                  Đã có Worktree — Sẽ chuyển thẳng tới Workspace này
                </span>
              ) : isExistingBranch ? (
                <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30">
                  Mở nhánh có sẵn ({effectiveBranch})
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                  Tạo nhánh mới -b {effectiveBranch}
                </span>
              )}
            </div>
          </div>

          {/* 3. Agent / Startup Terminal Selection (Orca Composer Agent Section) */}
          <div className="space-y-2">
            <label className="block text-zinc-300 font-medium">Khởi chạy ngay trong Workspace mới</label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setLaunchMode('codex')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'codex'
                    ? 'border-emerald-500 bg-emerald-950/30 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  Codex CLI
                </div>
                <div className="text-[10px] text-zinc-400 mt-0.5">Chạy AI agent ngay</div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('shell')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'shell'
                    ? 'border-sky-500 bg-sky-950/25 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <TerminalIcon className="w-3.5 h-3.5 text-sky-400" />
                  Blank Shell
                </div>
                <div className="text-[10px] text-zinc-400 mt-0.5">Mở PowerShell mới</div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('none')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'none'
                    ? 'border-violet-500 bg-violet-950/25 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <GitBranch className="w-3.5 h-3.5 text-violet-400" />
                  Chỉ tạo WT
                </div>
                <div className="text-[10px] text-zinc-400 mt-0.5">Mở Launchpad trống</div>
              </button>
            </div>

            {launchMode === 'codex' && codexAccounts.length > 0 && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-zinc-400 text-[11px]">Tài khoản Codex (CODEX_HOME):</span>
                <select
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 text-xs"
                >
                  <option value="">(Mặc định của Project / Global)</option>
                  {codexAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.display_name} ({acc.status})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {err && <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-900 text-red-300">{err}</div>}

          {/* Footer */}
          <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80">
            <span className="text-[11px] text-zinc-500">
              Nhấn <kbd className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">Enter</kbd> để tạo ngay
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={busy || !selectedProjectId}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1.5 cursor-pointer shadow-lg shadow-emerald-950/50"
              >
                <Plus className="w-3.5 h-3.5" />
                {busy
                  ? 'Đang tạo Worktree...'
                  : existingWorktreeForBranch
                    ? `Mở ${effectiveBranch}`
                    : `Create "${effectiveBranch}"`}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
