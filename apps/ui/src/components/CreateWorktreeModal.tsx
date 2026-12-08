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
import { ChevronDown, Dices, Folder, LoaderCircle, X } from 'lucide-react';
import { TakoSelect } from './TakoSelect';
import { useTranslation } from '../i18n';
import { showAlert } from './AppDialog';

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
  const [launchMode, setLaunchMode] = useState<WorkspaceLaunchMode>(
    () => loadSettings().defaultLaunchAgent,
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [setupScript, setSetupScript] = useState<string>('');
  const [setupScriptOpen, setSetupScriptOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = React.useId();
  const inputId = React.useId();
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
      setAdvancedOpen(false);
    }
  }, [projectId]);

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
  const pathQ = useQuery({
    queryKey: ['worktree-options', selectedProjectId],
    queryFn: () => api.getWorktreeOptions(selectedProjectId),
    enabled: Boolean(projectId && selectedProjectId),
  });
  useEffect(() => {
    if (!projectId || !selectedProjectId) return;
    const timer = window.setTimeout(() => {
      void api.prepareWorktree(selectedProjectId, baseBranch).catch(() => {});
    }, 200);
    return () => window.clearTimeout(timer);
  }, [projectId, selectedProjectId, baseBranch]);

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
      {
        value: '',
        label: pathQ.data?.override.base_branch
          ? `${t('worktree.defaultBase', 'Default worktree base')}: ${pathQ.data.override.base_branch}`
          : `HEAD (${activeProject?.git_branch || 'main'})`,
      },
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
  }, [
    activeProject?.git_branch,
    existingBranches,
    remoteBranches,
    pathQ.data?.override.base_branch,
    t,
  ]);

  useEffect(() => {
    if (!projectId) return;
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[role="listbox"]'))
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key === 'Tab') {
        const nodes = Array.from(
          dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
          ) || [],
        ).filter((node) => node.getClientRects().length);
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      if (previous?.isConnected) previous.focus();
    };
  }, [projectId]);

  if (!projectId) return null;

  const effectiveBranch = slugifyBranchName(branchInput) || suggestedName;
  const isExistingBranch = existingBranches.some(
    (b) => b.toLowerCase() === effectiveBranch.toLowerCase(),
  );
  const existingWorktreeForBranch = (worktreesQ.data?.items ?? []).find(
    (wt) => wt.branch && wt.branch.toLowerCase() === effectiveBranch.toLowerCase(),
  );
  const codexAccounts = accounts.filter((a) => a.provider === 'codex');

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy || !selectedProjectId || !effectiveBranch) return;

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
      const messages = [...(wt.warnings || [])];
      if (wt.base_refresh?.message && wt.base_refresh.status !== 'updated')
        messages.push(wt.base_refresh.message);
      if (messages.length)
        await showAlert({
          title: t('worktree.createdWarnings', 'Workspace created with warnings'),
          description: messages.join('\n'),
        });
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
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 sm:p-6"
      onClick={() => {
        if (!busyRef.current) closeRef.current();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        className="worktree-composer tako-dialog flex w-full max-w-lg max-h-[min(85dvh,720px)] flex-col overflow-hidden rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between px-6 pt-5 pb-3">
          <h2 id={titleId} className="text-base font-semibold">
            {t('worktree.modalTitle', 'New Workspace')}
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="wt-icon-button"
          >
            <X size={16} />
          </button>
        </header>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
            <fieldset disabled={busy} className="space-y-4 border-0 min-w-0">
              <div className="space-y-1.5">
                <label className="wt-label">{t('worktree.projectLabel', 'Project')}</label>
                <TakoSelect
                  value={selectedProjectId}
                  onChange={(pid) => {
                    setSelectedProjectId(pid);
                    setBaseBranch('');
                    setErr(null);
                    const prj = projects.find((p) => p.id === pid);
                    setSelectedAccountId(prj?.default_codex_account_id ?? '');
                    const script = loadProjectSetupScript(pid);
                    setSetupScript(script);
                    setSetupScriptOpen(Boolean(script.trim()));
                  }}
                  className="wt-picker w-full"
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor={inputId} className="wt-label">
                    {t('worktree.createFromShort', 'Create From')}{' '}
                    <span className="font-normal opacity-60">
                      {t('common.optional', '[Optional]')}
                    </span>
                  </label>
                  <TakoSelect
                    value={baseBranch}
                    onChange={setBaseBranch}
                    disabled={isExistingBranch}
                    mono
                    className="wt-picker max-w-[48%] h-7 text-xs"
                    options={baseBranchOptions}
                  />
                </div>
                <div className="relative">
                  <input
                    id={inputId}
                    ref={inputRef}
                    value={branchInput}
                    onChange={(e) => setBranchInput(e.target.value)}
                    placeholder={suggestedName}
                    autoComplete="off"
                    className="wt-input w-full pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setBranchInput('');
                      setRandomSeed((s) => s + 1);
                      inputRef.current?.focus();
                    }}
                    aria-label={t('worktree.randomizeTooltip', 'Randomize suggested name')}
                    title={t('worktree.randomizeTooltip', 'Randomize suggested name')}
                    className="wt-icon-button absolute right-1 top-1"
                  >
                    <Dices size={15} />
                  </button>
                </div>
                <p className="text-xs text-[var(--fg-secondary)] break-words" aria-live="polite">
                  {existingWorktreeForBranch
                    ? t(
                        'worktree.existingWorktreeBadge',
                        'Worktree exists — Switch directly to this workspace',
                      )
                    : isExistingBranch
                      ? t('worktree.existingBranchBadge', 'Checkout existing branch ({{branch}})', {
                          branch: effectiveBranch,
                        })
                      : t('worktree.newBranchPreview', 'Creates branch {{branch}}', {
                          branch: effectiveBranch,
                        })}
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="wt-label">
                  {t('worktree.agentLabel', 'Agent')}{' '}
                  <span className="font-normal opacity-60">
                    {t('common.optional', '[Optional]')}
                  </span>
                </label>
                <TakoSelect
                  value={launchMode}
                  onChange={(v) => setLaunchMode(v as WorkspaceLaunchMode)}
                  className="wt-picker w-full"
                  options={[
                    { value: 'codex', label: 'Codex' },
                    { value: 'antigravity', label: 'Antigravity' },
                    {
                      value: 'shell',
                      label: t('worktree.launchShellTitle', 'Terminal'),
                    },
                    {
                      value: 'none',
                      label: t('worktree.launchNoneTitle', 'Worktree only'),
                    },
                  ]}
                />
              </div>
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
                className="wt-disclosure"
              >
                <ChevronDown size={14} className={advancedOpen ? '' : '-rotate-90'} />
                {t('worktree.advancedOptions', 'Advanced options')}
                {setupScript.trim() && (
                  <span className="ml-auto text-xs">
                    {t('worktree.setupConfigured', 'Setup configured')}
                  </span>
                )}
              </button>
              {advancedOpen && (
                <div className="space-y-4 border-t border-[var(--border-subtle)] pt-4">
                  {launchMode === 'codex' && codexAccounts.length > 0 && (
                    <div className="space-y-1.5">
                      <label className="wt-label">
                        {t('worktree.codexAccountShort', 'Codex account')}
                      </label>
                      <TakoSelect
                        value={selectedAccountId}
                        onChange={setSelectedAccountId}
                        className="wt-picker w-full"
                        options={[
                          {
                            value: '',
                            label: t(
                              'worktree.projectOrGlobalDefault',
                              '(Project / Global Default)',
                            ),
                          },
                          ...codexAccounts.map((acc) => ({
                            value: acc.id,
                            label: acc.email || acc.display_name,
                          })),
                        ]}
                      />
                    </div>
                  )}
                  <div className="space-y-2">
                    <button
                      type="button"
                      aria-expanded={setupScriptOpen}
                      onClick={() => setSetupScriptOpen((v) => !v)}
                      className="wt-disclosure"
                    >
                      <ChevronDown size={14} className={setupScriptOpen ? '' : '-rotate-90'} />
                      {t('worktree.setupScriptToggle', 'Setup script (runs in new worktree)')}
                    </button>
                    {setupScriptOpen && (
                      <textarea
                        aria-label={t(
                          'worktree.setupScriptToggle',
                          'Setup script (runs in new worktree)',
                        )}
                        rows={3}
                        value={setupScript}
                        onChange={(e) => setSetupScript(e.target.value)}
                        placeholder="pnpm install"
                        className="wt-input w-full font-mono resize-y"
                      />
                    )}
                  </div>
                  {pathQ.data && (
                    <p className="flex items-start gap-2 text-xs text-[var(--fg-secondary)]">
                      <Folder size={14} className="shrink-0 mt-0.5" />
                      <span className="min-w-0 break-all">
                        {t('worktree.currentRoot', 'Current directory')}
                        <br />
                        <code>{pathQ.data.workspace_root}</code>
                      </span>
                    </p>
                  )}
                </div>
              )}
            </fieldset>
          </div>
          <footer className="shrink-0 border-t border-[var(--border-subtle)] px-6 py-4 space-y-3">
            {err && (
              <div
                role="alert"
                className="rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-300"
              >
                {err}
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span role="status" className="text-xs text-[var(--fg-secondary)]">
                {busy ? t('worktree.creatingStatus', 'Preparing workspace…') : ''}
              </span>
              <button
                type="submit"
                disabled={busy || !selectedProjectId}
                className="wt-primary"
                aria-label={
                  existingWorktreeForBranch
                    ? t('worktree.openExistingBtn', 'Open "{{branch}}"', {
                        branch: effectiveBranch,
                      })
                    : t('worktree.createNewBtn', 'Create "{{branch}}"', {
                        branch: effectiveBranch,
                      })
                }
              >
                {busy && <LoaderCircle size={14} className="animate-spin" />}
                {busy
                  ? t('worktree.creatingBtn', 'Creating...')
                  : existingWorktreeForBranch
                    ? t('common.open', 'Open')
                    : t('common.create', 'Create')}
                <kbd className="hidden sm:inline text-xs opacity-60">?</kbd>
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
};
