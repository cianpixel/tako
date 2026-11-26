import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, Project, Worktree } from '../api/client';
import { loadSettings } from '../utils/settings';
import { slugifyBranchName, suggestWorkspaceName } from '../utils/workspaceNames';
import { Dices, Folder, GitBranch, Plus, Terminal as TerminalIcon, X } from 'lucide-react';
import { OpenAIIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';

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
  const { t } = useTranslation();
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
      setErr(e.message || t('worktree.createFailed', 'Failed to create workspace (worktree)'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[10px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-white/[0.06] text-[#e5e5e5] border border-white/[0.08]">
              <GitBranch className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#f0f0f0]">
                {t('worktree.modalTitle', 'New Workspace')}
              </h2>
              <p className="text-[11px] text-[#8a8a90]">
                {t(
                  'worktree.modalSubtitle',
                  'Each workspace is an isolated Git worktree with its own terminal tabs',
                )}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          {/* 1. Project & Base Branch Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[#9e9e9e] font-medium mb-1">
                {t('worktree.projectLabel', 'Project')}
              </label>
              <select
                value={selectedProjectId}
                onChange={(e) => {
                  const pid = e.target.value;
                  setSelectedProjectId(pid);
                  const prj = projects.find((p) => p.id === pid);
                  setSelectedAccountId(prj?.default_codex_account_id ?? '');
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#f0f0f0] font-medium focus:outline-none focus:border-white/[0.22]"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[#9e9e9e] font-medium mb-1">
                {t('worktree.createFromLabel', 'Create From (Base ref)')}
              </label>
              <select
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                disabled={isExistingBranch}
                className="w-full px-3 py-2 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] font-mono disabled:opacity-40 focus:outline-none focus:border-white/[0.22]"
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

          {/* 2. Workspace / Branch Name with Tako-style Auto-Suggestion */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[#c4c4c4] font-medium">
                {t('worktree.branchNameLabel', 'Workspace / Branch name')}{' '}
                <span className="text-[#737373] font-normal">{t('common.optional', '[Optional]')}</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setBranchInput('');
                  setRandomSeed((s) => s + 1);
                }}
                title={t('worktree.randomizeTooltip', 'Randomize suggested name')}
                className="text-[11px] text-[#a3a3a3] hover:text-[#f0f0f0] flex items-center gap-1 cursor-pointer"
              >
                <Dices className="w-3 h-3" /> {t('worktree.suggestedPrefix', 'Suggested:')}{' '}
                <span className="font-mono text-[#e5e5e5]">{suggestedName}</span>
              </button>
            </div>

            <input
              ref={inputRef}
              value={branchInput}
              onChange={(e) => setBranchInput(e.target.value)}
              placeholder={suggestedName}
              className="w-full px-3 py-2 rounded-lg bg-[#0e0e10] border border-white/[0.08] font-mono text-[#f0f0f0] placeholder:text-[#636369] focus:outline-none focus:border-white/[0.22]"
            />

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#8a8a90]">
              <span className="flex items-center gap-1.5">
                <Folder className="w-3 h-3 text-[#737373]" />
                Worktree: <code className="text-[#e5e5e5] font-mono">{effectiveBranch}</code>
              </span>
              {existingWorktreeForBranch ? (
                <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[#c4c4c4] border border-white/[0.08]">
                  {t('worktree.existingWorktreeBadge', 'Worktree exists — Switch directly to this workspace')}
                </span>
              ) : isExistingBranch ? (
                <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[#c4c4c4] border border-white/[0.08]">
                  {t('worktree.existingBranchBadge', 'Checkout existing branch ({{branch}})', {
                    branch: effectiveBranch,
                  })}
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-white/[0.04] text-[#9e9e9e] border border-white/[0.06]">
                  {t('worktree.newBranchBadge', 'Create new branch -b {{branch}}', {
                    branch: effectiveBranch,
                  })}
                </span>
              )}
            </div>
          </div>

          {/* 3. Agent / Startup Terminal Selection */}
          <div className="space-y-2">
            <label className="block text-[#c4c4c4] font-medium">
              {t('worktree.agentLabel', 'Agent')}{' '}
              <span className="text-[#737373] font-normal">{t('common.optional', '[Optional]')}</span>
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setLaunchMode('codex')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'codex'
                    ? 'border-white/[0.22] bg-[#232327] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#0e0e10] text-[#8a8a90] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <OpenAIIcon className="w-3.5 h-3.5 text-[#e4e4e7]" />
                  Codex CLI
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchCodexSub', 'Launch AI agent immediately')}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('shell')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'shell'
                    ? 'border-white/[0.22] bg-[#232327] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#0e0e10] text-[#8a8a90] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <TerminalIcon className="w-3.5 h-3.5 text-[#d4d4d4]" />
                  {t('worktree.launchShellTitle', 'Blank Terminal')}
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchShellSub', 'Open a new PowerShell')}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('none')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'none'
                    ? 'border-white/[0.22] bg-[#232327] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#0e0e10] text-[#8a8a90] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <GitBranch className="w-3.5 h-3.5 text-[#d4d4d4]" />
                  {t('worktree.launchNoneTitle', 'Worktree only')}
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchNoneSub', 'Open empty Launchpad')}
                </div>
              </button>
            </div>

            {launchMode === 'codex' && codexAccounts.length > 0 && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[#8a8a90] text-[11px]">
                  {t('worktree.codexAccountLabel', 'Codex Account (CODEX_HOME):')}
                </span>
                <select
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] text-xs"
                >
                  <option value="">{t('worktree.projectOrGlobalDefault', '(Project / Global Default)')}</option>
                  {codexAccounts.map((acc) => {
                    const label =
                      acc.email && acc.email !== acc.display_name
                        ? `${acc.display_name} (${acc.email})`
                        : acc.email || acc.display_name;
                    return (
                      <option key={acc.id} value={acc.id}>
                        {label} {acc.plan_label ? `· ${acc.plan_label}` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>

          {err && <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-900 text-red-300">{err}</div>}

          {/* Footer (Tako style high-contrast white primary button) */}
          <div className="flex items-center justify-between pt-2 border-t border-white/[0.07]">
            <span className="text-[11px] text-[#737373]">
              {t('worktree.pressEnterHint', 'Press Enter to create')}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg border border-white/[0.08] text-[#c4c4c4] hover:bg-white/[0.05] cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || !selectedProjectId}
                className="px-4 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {busy
                  ? t('worktree.creatingBtn', 'Creating...')
                  : existingWorktreeForBranch
                    ? t('worktree.openExistingBtn', 'Open "{{branch}}"', { branch: effectiveBranch })
                    : t('worktree.createNewBtn', 'Create "{{branch}}"', { branch: effectiveBranch })}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
