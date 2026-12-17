import {RetainedOverlay} from './overlays/RadixOverlays';
import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Project, type WorktreeSettings, type WorktreePathOverride } from '../api/client';
import { useTranslation } from '../i18n';
import { FolderPickerModal } from './FolderPickerModal';
import { TakoSelect } from './TakoSelect';
import { FolderOpen, RotateCcw } from 'lucide-react';

// Each panel owns one scope. Global edits never write a project's overrides.
export function WorktreeSettingsSection({
  project,
  mode = 'folder',
}: {
  project?: Project;
  mode?: 'folder' | 'project' | 'git';
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const host = useQuery({ queryKey: ['worktree-settings'], queryFn: api.getWorktreeSettings });
  const options = useQuery({
    queryKey: ['worktree-options', project?.id],
    queryFn: () => api.getWorktreeOptions(project!.id),
    enabled: mode === 'project' && Boolean(project),
  });
  const branches = useQuery({
    queryKey: ['branches', project?.id],
    queryFn: () => api.listBranches(project!.id),
    enabled: mode === 'project' && Boolean(project),
  });
  const globalSave = useMutation({
    scope: { id: 'worktree-settings' },
    mutationFn: async (patch: Partial<WorktreeSettings>) =>
      api.putWorktreeSettings({ ...(await api.getWorktreeSettings()), ...patch }),
    onSuccess: (data) => {
      qc.setQueryData(['worktree-settings'], data);
      void qc.invalidateQueries({ queryKey: ['worktree-options'] });
    },
  });
  const projectSave = useMutation({
    scope: { id: `worktree-options-${project?.id}` },
    mutationFn: async (patch: Partial<WorktreePathOverride>) => {
      const current = await api.getWorktreeOptions(project!.id);
      return api.putWorktreeOptions(project!.id, { ...current.override, ...patch });
    },
    onSuccess: (data) => qc.setQueryData(['worktree-options', project?.id], data),
  });
  const projectMode = mode === 'project';
  const pending = projectMode ? projectSave.isPending : globalSave.isPending;
  const error = projectMode ? projectSave.error : globalSave.error;
  const queryError = projectMode ? options.error : host.error;
  const ready = Boolean(host.data && (!projectMode || options.data));
  if (projectMode && !project) return null;
  const heading =
    mode === 'folder'
      ? t('worktree.workspaceFolder', 'Workspace folder')
      : mode === 'git'
        ? t('worktree.gitTitle', 'Git')
        : t('worktree.worktreeDefaults', 'Worktree defaults');
  return (
    <section className="worktree-settings space-y-3" aria-label={heading}>
      <h3 className="text-[15px] font-semibold">{heading}</h3>
      {!ready ? (
        <p role={queryError ? 'alert' : 'status'} className="wt-help">
          {queryError?.message || t('worktree.settingsLoading', 'Loading worktree settings…')}
        </p>
      ) : (
        <fieldset disabled={pending} className="wt-settings-group border-0">
          {mode === 'folder' && (
            <>
              <div className="wt-settings-row !block space-y-2">
                <div className="text-sm font-medium">
                  {t('worktree.workspaceDirectory', 'Workspace directory')}
                </div>
                <WorktreeDirectoryInput
                  value={host.data!.workspace_dir}
                  fallback="~/tako/workspaces"
                  label={t('worktree.workspaceDirectory', 'Workspace directory')}
                  onCommit={(workspace_dir) => globalSave.mutate({ workspace_dir })}
                />
                <p className="wt-help">
                  {t(
                    'worktree.directoryHelp',
                    'Use a relative path for a per-project location, or an absolute path for one shared folder.',
                  )}
                </p>
              </div>
              <div className="wt-settings-row">
                <div>
                  <div className="text-sm font-medium">
                    {t('worktree.folderPerProject', 'Folder per project')}
                  </div>
                  <p className="wt-help">
                    {t(
                      'worktree.folderPerProjectHelp',
                      'Create workspaces inside a repository-named subfolder.',
                    )}
                  </p>
                </div>
                <WorktreeSwitch
                  label={t('worktree.folderPerProject', 'Folder per project')}
                  checked={host.data!.nest_workspaces}
                  onChange={(nest_workspaces) => globalSave.mutate({ nest_workspaces })}
                />
              </div>
            </>
          )}
          {mode === 'git' && (
            <div className="wt-settings-row">
              <div>
                <div className="text-sm font-medium">
                  {t('worktree.keepLocalMain', 'Keep local main up to date')}
                </div>
                <p className="wt-help">
                  {t(
                    'worktree.keepLocalMainHelp',
                    'When creating a workspace, refresh the remote base and safely fast-forward the matching local branch. Skip branches with uncommitted changes or local-only commits.',
                  )}
                </p>
              </div>
              <WorktreeSwitch
                label={t('worktree.keepLocalMain', 'Keep local main up to date')}
                checked={host.data!.refresh_base}
                onChange={(refresh_base) => globalSave.mutate({ refresh_base })}
              />
            </div>
          )}
          {projectMode && (
            <>
              <div className="wt-settings-row !block space-y-2">
                <div className="text-sm font-medium">
                  {t('worktree.defaultBase', 'Default worktree base')}
                </div>
                <p className="wt-help">
                  {t(
                    'worktree.defaultBaseHelp',
                    'Default base branch or ref when creating worktrees.',
                  )}
                </p>
                <TakoSelect
                  className="wt-picker w-full"
                  value={options.data!.override.base_branch || ''}
                  onChange={(base_branch) => projectSave.mutate({ base_branch })}
                  options={[
                    { value: '', label: t('worktree.usePrimary', 'Use primary branch') },
                    ...Array.from(
                      new Set([
                        ...(branches.data?.items || []),
                        ...(branches.data?.remote_items || []),
                        ...(options.data!.override.base_branch
                          ? [options.data!.override.base_branch]
                          : []),
                      ]),
                    ).map((value) => ({ value, label: value })),
                  ]}
                />
                {branches.error && (
                  <p role="alert" className="text-xs text-rose-400">
                    {branches.error.message}
                  </p>
                )}
              </div>
              <div className="wt-settings-row !block space-y-2">
                <div className="text-sm font-medium">
                  {t('worktree.worktreeLocation', 'Worktree location')}
                </div>
                <p className="wt-help">
                  {t(
                    'worktree.projectLocationHelp',
                    'Project-specific directory for new worktrees.',
                  )}
                </p>
                <WorktreeDirectoryInput
                  key={project!.id}
                  value={options.data!.override.workspace_dir}
                  fallback={host.data!.workspace_dir || '~/tako/workspaces'}
                  label={t('worktree.worktreeLocation', 'Worktree location')}
                  onCommit={(workspace_dir) => projectSave.mutate({ workspace_dir })}
                />
                <p className="wt-help">
                  {t(
                    'worktree.relativeProjectHelp',
                    'Relative paths resolve from this project root.',
                  )}
                </p>
                <p className="wt-help break-all font-mono">{options.data!.workspace_root}</p>
              </div>
            </>
          )}
        </fieldset>
      )}
      <div aria-live="polite" className="min-h-4">
        {error ? (
          <div className="flex items-center gap-2">
            <p role="alert" className="text-xs text-rose-400">
              {error.message}
            </p>
            <button
              type="button"
              className="wt-outline"
              onClick={() => {
                if (projectMode && projectSave.variables) projectSave.mutate(projectSave.variables);
                else if (globalSave.variables) globalSave.mutate(globalSave.variables);
              }}
            >
              {t('common.retry', 'Retry')}
            </button>
          </div>
        ) : (
          <p role="status" className="wt-help">
            {pending
              ? t('common.saving', 'Saving…')
              : (projectMode ? projectSave.isSuccess : globalSave.isSuccess)
                ? t('common.saved', 'Saved')
                : ''}
          </p>
        )}
      </div>
    </section>
  );
}

function WorktreeDirectoryInput({
  value,
  fallback,
  label,
  onCommit,
}: {
  value: string;
  fallback: string;
  label: string;
  onCommit: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const [browse, setBrowse] = useState(false);
  const editing = useRef(false);
  const skipBlur = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  const commit = (next: string) => {
    const normalized = next.trim();
    setDraft(normalized);
    if (normalized !== value) onCommit(normalized);
  };
  return (
    <>
      <div className="flex min-w-0 gap-2">
        <input
          aria-label={label}
          className="wt-input min-w-0 flex-1 font-mono"
          value={draft}
          placeholder={fallback}
          onFocus={() => {
            editing.current = true;
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            editing.current = false;
            if (skipBlur.current) {
              skipBlur.current = false;
              return;
            }
            commit(draft);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              skipBlur.current = true;
              setDraft(value);
              e.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          className="wt-outline shrink-0"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setBrowse(true)}
          aria-label={`${t('common.browse', 'Browse')}: ${label}`}
        >
          <FolderOpen size={14} />
          <span className="hidden sm:inline">{t('common.browse', 'Browse')}</span>
        </button>
        {value && (
          <button
            type="button"
            className="wt-icon-button self-center shrink-0"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => commit('')}
            aria-label={`${t('worktree.useGlobal', 'Use global')}: ${label}`}
            title={t('worktree.useGlobal', 'Use global')}
          >
            <RotateCcw size={14} />
          </button>
        )}
      </div>
      <RetainedOverlay>{(browse) && <FolderPickerModal
        open={browse}
        initialPath={value || undefined}
        onClose={() => setBrowse(false)}
        onSelect={(path) => {
          setBrowse(false);
          editing.current = false;
          commit(path);
        }}
      />}</RetainedOverlay>
    </>
  );
}
function WorktreeSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="wt-switch"
    >
      <span />
    </button>
  );
}
