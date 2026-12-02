import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, Project, Worktree } from '../api/client';
import { loadSettings } from '../utils/settings';
import { pushSyncedPref } from '../utils/syncedPrefs';
import {
  loadProjectSetupScript,
  normalizeProjectSetupScript,
  SETUP_SCRIPTS_STORAGE_KEY,
  slugifyBranchName,
  suggestWorkspaceName,
} from '../utils/workspaceNames';
import { ChevronDown, Dices, Folder, GitBranch, Plus, Terminal as TerminalIcon, Wrench, X } from 'lucide-react';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { TakoSelect } from './TakoSelect';
import { useTranslation } from '../i18n';

export type WorkspaceLaunchMode = 'codex' | 'antigravity' | 'shell' | 'none';

export interface WorkspaceCreatedAction {
  projectId: string;
  worktree: Worktree;
  launchMode: WorkspaceLaunchMode;
  accountId?: string;
  setupScript?: string;
}

function saveProjectSetupScript(projectId: string, script: string): void {
  try {
    const raw = localStorage.getItem(SETUP_SCRIPTS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    if (script.trim()) {
      parsed[projectId] = script;
    } else {
      delete parsed[projectId];
    }
    localStorage.setItem(SETUP_SCRIPTS_STORAGE_KEY, JSON.stringify(parsed));
    pushSyncedPref('worktree_setup_scripts', parsed);
  } catch {
    // ignore storage errors
  }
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
  const [setupScript, setSetupScript] = useState<string>('');
  const [setupScriptOpen, setSetupScriptOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (projectId) {
      setSelectedProjectId(projectId);
      const prj = projects.find((p) => p.id === projectId);
      setSelectedAccountId(prj?.default_codex_account_id ?? '');
      const savedScript = loadProjectSetupScript(projectId);
      setSetupScript(savedScript);
      setSetupScriptOpen(Boolean(savedScript.trim()));
      setLaunchMode(loadSettings().defaultLaunchAgent);
      setBranchInput('');
      setBaseBranch('');
      setErr(null);
      void api.prepareWorktree(projectId).catch(() => {});
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [projectId, projects]);

  useEffect(() => {
    if (!projectId) return;
    const onScriptsUpdated = () => {
      const saved = loadProjectSetupScript(selectedProjectId || projectId);
      setSetupScript(saved);
      if (saved.trim()) setSetupScriptOpen(true);
    };
    const onSettingsUpdated = () => {
      setLaunchMode(loadSettings().defaultLaunchAgent);
    };
    window.addEventListener('tako:setup-scripts-updated', onScriptsUpdated);
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => {
      window.removeEventListener('tako:setup-scripts-updated', onScriptsUpdated);
      window.removeEventListener('tako:settings-updated', onSettingsUpdated);
    };
  }, [projectId, selectedProjectId]);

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
    const local = branchesQ.data?.items ?? [];
    const remoteLeaves = (branchesQ.data?.remote_items ?? []).map((r) => {
      const idx = r.indexOf('/');
      return idx >= 0 ? r.slice(idx + 1) : r;
    });
    return suggestWorkspaceName(worktreesQ.data?.items ?? [], [...local, ...remoteLeaves]);
  }, [worktreesQ.data, branchesQ.data, randomSeed]);

  const existingBranches = branchesQ.data?.items ?? [];
  const remoteBranches = branchesQ.data?.remote_items ?? [];
  const baseBranchOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: { value: string; label: string }[] = [
      { value: '', label: `HEAD (${activeProject?.git_branch || 'main'})` },
    ];
    for (const b of existingBranches) {
      if (!seen.has(b)) {
        seen.add(b);
        opts.push({ value: b, label: b });
      }
    }
    for (const rb of remoteBranches) {
      if (!seen.has(rb)) {
        seen.add(rb);
        opts.push({ value: rb, label: rb });
      }
    }
    return opts;
  }, [activeProject?.git_branch, existingBranches, remoteBranches]);

  if (!projectId) return null;

  const effectiveBranch = slugifyBranchName(branchInput) || suggestedName;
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
      saveProjectSetupScript(selectedProjectId, setupScript);
      const wt = await api.createWorktree(selectedProjectId, {
        branch: effectiveBranch,
        base_branch: baseBranch || undefined,
      });
      qc.invalidateQueries({ queryKey: ['worktrees', selectedProjectId] });
      qc.invalidateQueries({ queryKey: ['branches', selectedProjectId] });
      const normalizedSetup = normalizeProjectSetupScript(setupScript);
      onCreated({
        projectId: selectedProjectId,
        worktree: wt,
        launchMode,
        accountId: selectedAccountId || undefined,
        setupScript: normalizedSetup || undefined,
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
        className="w-full max-w-lg rounded-[12px] tako-dialog overflow-hidden"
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
              <p className="text-[11px] text-[#acacac]">
                {t(
                  'worktree.modalSubtitle',
                  'Each workspace is an isolated Git worktree with its own terminal tabs',
                )}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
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
              <TakoSelect
                value={selectedProjectId}
                onChange={(pid) => {
                  setSelectedProjectId(pid);
                  const prj = projects.find((p) => p.id === pid);
                  setSelectedAccountId(prj?.default_codex_account_id ?? '');
                  const nextScript = loadProjectSetupScript(pid);
                  setSetupScript(nextScript);
                  setSetupScriptOpen(Boolean(nextScript.trim()));
                  void api.prepareWorktree(pid).catch(() => {});
                }}
                className="w-full h-9 rounded-lg bg-[#121212] border-white/[0.08] font-medium"
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
              />
            </div>

            <div>
              <label className="block text-[#9e9e9e] font-medium mb-1">
                {t('worktree.createFromLabel', 'Create From (Base ref)')}
              </label>
              <TakoSelect
                value={baseBranch}
                onChange={setBaseBranch}
                disabled={isExistingBranch}
                mono
                className="w-full h-9 rounded-lg bg-[#121212] border-white/[0.08]"
                options={baseBranchOptions}
              />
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
              className="w-full px-3 py-2 rounded-lg bg-[#121212] border border-white/[0.08] font-mono text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.22]"
            />

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#acacac]">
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
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => setLaunchMode('codex')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'codex'
                    ? 'border-white/[0.22] bg-[#262626] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#121212] text-[#acacac] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <OpenAIIcon className="w-3.5 h-3.5 text-[#e5e5e5]" />
                  Codex
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchCodexSub', 'Launch Codex CLI')}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('antigravity')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'antigravity'
                    ? 'border-white/[0.22] bg-[#262626] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#121212] text-[#acacac] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <AntigravityIcon className="w-3.5 h-3.5" />
                  Antigravity
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchAgySub', 'Launch agy CLI')}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('shell')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'shell'
                    ? 'border-white/[0.22] bg-[#262626] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#121212] text-[#acacac] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <TerminalIcon className="w-3.5 h-3.5 text-[#d4d4d4]" />
                  {t('worktree.launchShellTitle', 'Terminal')}
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchShellSub', 'Open PowerShell')}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setLaunchMode('none')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  launchMode === 'none'
                    ? 'border-white/[0.22] bg-[#262626] text-[#f0f0f0]'
                    : 'border-white/[0.07] bg-[#121212] text-[#acacac] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs text-[#f0f0f0]">
                  <GitBranch className="w-3.5 h-3.5 text-[#d4d4d4]" />
                  {t('worktree.launchNoneTitle', 'Worktree only')}
                </div>
                <div className="text-[10px] text-[#737373] mt-0.5">
                  {t('worktree.launchNoneSub', 'Empty Launchpad')}
                </div>
              </button>
            </div>

            {/* 4. Optional Setup Script (persisted per project) */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setSetupScriptOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
              >
                <ChevronDown
                  className={`w-3 h-3 transition-transform ${setupScriptOpen ? '' : '-rotate-90'}`}
                />
                <Wrench className="w-3 h-3" />
                <span>{t('worktree.setupScriptToggle', 'Setup script (runs in new worktree)')}</span>
                {setupScript.trim() && (
                  <span className="px-1.5 py-0 rounded bg-white/[0.08] text-[10px] text-[#e5e5e5]">
                    configured
                  </span>
                )}
              </button>
              {setupScriptOpen && (
                <textarea
                  rows={2}
                  value={setupScript}
                  onChange={(e) => setSetupScript(e.target.value)}
                  placeholder={t(
                    'worktree.setupScriptPlaceholder',
                    'e.g. pnpm install',
                  )}
                  className="mt-1.5 w-full resize-none rounded-lg bg-[#121212] border border-white/[0.08] px-3 py-2 font-mono text-[11.5px] text-[#f0f0f0] placeholder:text-[#525252] focus:outline-none focus:border-white/[0.22]"
                />
              )}
            </div>

            {launchMode === 'codex' && codexAccounts.length > 0 && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[#acacac] text-[11px]">
                  {t('worktree.codexAccountLabel', 'Codex Account (CODEX_HOME):')}
                </span>
                <TakoSelect
                  value={selectedAccountId}
                  onChange={setSelectedAccountId}
                  align="right"
                  className="min-w-[220px] max-w-[300px] bg-[#121212] border-white/[0.08] rounded-lg"
                  options={[
                    { value: '', label: t('worktree.projectOrGlobalDefault', '(Project / Global Default)') },
                    ...codexAccounts.map((acc) => {
                      const label =
                        acc.email && acc.email !== acc.display_name
                          ? `${acc.display_name} (${acc.email})`
                          : acc.email || acc.display_name;
                      return {
                        value: acc.id,
                        label: `${label}${acc.plan_label ? ` · ${acc.plan_label}` : ''}`,
                      };
                    }),
                  ]}
                />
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
