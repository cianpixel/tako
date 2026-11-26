import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  CloneTargetCheckResult,
  InspectFolderResult,
  Project,
} from '../api/client';
import { FolderPickerModal } from './FolderPickerModal';
import { useTranslation } from '../i18n';
import {
  ArrowLeft,
  ChevronDown,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  Loader2,
  Pencil,
  Plus,
  X,
} from 'lucide-react';

export type AddProjectEntryRequestInput =
  | { kind: 'start' }
  | { kind: 'clone' }
  | { kind: 'create' }
  | { kind: 'picked-path'; path: string; preloadedInspect?: InspectFolderResult }
  | { kind: 'remote-host'; mode: 'ssh' | 'server' | 'wsl' };

export type AddProjectEntryRequest = AddProjectEntryRequestInput & { id: number };

interface AddProjectModalProps {
  request: AddProjectEntryRequest | null;
  onClose: () => void;
  onProjectAdded: (project: Project, groupName?: string) => void;
  onProjectsBatchAdded?: (projects: Project[], groupName?: string) => void;
}

type ModalStep = 'start' | 'clone' | 'create' | 'nested' | 'non-git' | 'remote-host';

interface CloneFolderOverride {
  name: string;
  taken: {
    folderName: string;
    reason: 'other-repository' | 'not-empty';
  };
}

function joinPath(parentPath: string, childName: string): string {
  const parent = parentPath.trim().replace(/[\\/]+$/, '');
  const child = childName.trim().replace(/^[\\/]+/, '');
  if (!parent || !child) return parent || child;
  const sep = parent.includes('\\') ? '\\' : '/';
  if (parent === '/' || /^[A-Za-z]:[\\/]?$/.test(parent)) {
    return `${parent.replace(/[\\/]+$/, '')}${sep}${child}`;
  }
  return `${parent}${sep}${child}`;
}

function formatCreateProjectParentSummary(parent: string, defaultParent: string): string {
  const trimmed = parent.trim();
  if (!trimmed) return 'location not selected';
  if (
    defaultParent &&
    trimmed.toLowerCase() === defaultParent.toLowerCase() &&
    /[\\/](?:tako|orca)[\\/]projects$/i.test(trimmed)
  ) {
    return '~/tako/projects';
  }
  return trimmed;
}

export const AddProjectModal: React.FC<AddProjectModalProps> = ({
  request,
  onClose,
  onProjectAdded,
  onProjectsBatchAdded,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const defaultsQ = useQuery({
    queryKey: ['project-defaults'],
    queryFn: api.getProjectDefaults,
    enabled: request !== null,
  });

  const [step, setStep] = useState<ModalStep>('start');
  const [directEntry, setDirectEntry] = useState(false);
  const [handledRequestId, setHandledRequestId] = useState<number | null>(null);

  // Clone step state
  const [cloneUrl, setCloneUrl] = useState('');
  const [cloneDestination, setCloneDestination] = useState('');
  const [cloneFolder, setCloneFolder] = useState<CloneFolderOverride | null>(null);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [isCloning, setIsCloning] = useState(false);

  // Create new project step state
  const [createName, setCreateName] = useState('');
  const [createParent, setCreateParent] = useState('');
  const [createAdvancedOpen, setCreateAdvancedOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Picked folder / Nested repo scan / Non-git confirmation state
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectFolderResult | null>(null);
  const [nestedSelectedPaths, setNestedSelectedPaths] = useState<Set<string>>(new Set());
  const [nestedGroupName, setNestedGroupName] = useState('');
  const [pendingImportMode, setPendingImportMode] = useState<'folder' | 'group' | 'separate' | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // Remote host modal mode ('ssh' | 'server' | 'wsl')
  const [remoteHostMode, setRemoteHostMode] = useState<'ssh' | 'server' | 'wsl'>('ssh');
  const [sshHostName, setSshHostName] = useState('');
  const [sshTarget, setSshTarget] = useState('');

  // In-app fallback folder picker state
  const [folderPickerTarget, setFolderPickerTarget] = useState<null | 'browse-project' | 'clone-dest' | 'create-parent'>(null);

  const groupNameInputId = useId();

  // Auto-fill default paths once defaults arrive
  useEffect(() => {
    if (!defaultsQ.data) return;
    if (!cloneDestination && defaultsQ.data.default_clone_dest) {
      setCloneDestination(defaultsQ.data.default_clone_dest);
    }
    if (!createParent && defaultsQ.data.default_create_parent) {
      setCreateParent(defaultsQ.data.default_create_parent);
    }
  }, [defaultsQ.data, cloneDestination, createParent]);

  const applyInspectResult = useCallback(
    async (res: InspectFolderResult) => {
      if (res.selected_path_kind === 'git_repo') {
        const prj = await api.createProject(res.selected_path);
        qc.invalidateQueries({ queryKey: ['projects'] });
        onProjectAdded(prj);
        onClose();
        return;
      }
      setInspectResult(res);
      if (res.repos.length > 0) {
        setNestedSelectedPaths(new Set(res.repos.map((r) => r.path)));
        const baseName =
          res.selected_path.split(/[\\/]/).filter(Boolean).pop() || res.selected_path;
        setNestedGroupName(baseName);
        setStep('nested');
      } else {
        setStep('non-git');
      }
    },
    [qc, onProjectAdded, onClose],
  );

  const inspectAndRouteLocalPath = useCallback(
    async (rawPath: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) return;
      setIsInspecting(true);
      setImportError(null);
      try {
        const res = await api.inspectProjectFolder(trimmed);
        await applyInspectResult(res);
      } catch (err: any) {
        setImportError(err.message || 'Failed to inspect folder');
        setStep('start');
      } finally {
        setIsInspecting(false);
      }
    },
    [applyInspectResult],
  );

  // Initialize state whenever a new entry request arrives
  useEffect(() => {
    if (!request) {
      setHandledRequestId(null);
      return;
    }
    setCloneUrl('');
    setCloneFolder(null);
    setCloneError(null);
    setIsCloning(false);
    setCreateName('');
    setCreateAdvancedOpen(false);
    setCreateError(null);
    setIsCreating(false);
    setInspectResult(null);
    setImportError(null);
    setIsImporting(false);
    setPendingImportMode(null);

    if (defaultsQ.data?.default_clone_dest) {
      setCloneDestination(defaultsQ.data.default_clone_dest);
    }
    if (defaultsQ.data?.default_create_parent) {
      setCreateParent(defaultsQ.data.default_create_parent);
    }

    if (request.kind === 'clone') {
      setDirectEntry(true);
      setStep('clone');
      setHandledRequestId(request.id);
    } else if (request.kind === 'create') {
      setDirectEntry(true);
      setStep('create');
      setHandledRequestId(request.id);
    } else if (request.kind === 'remote-host') {
      setDirectEntry(true);
      setRemoteHostMode(request.mode);
      setStep('remote-host');
      setHandledRequestId(request.id);
    } else if (request.kind === 'picked-path') {
      setDirectEntry(true);
      setHandledRequestId(request.id);
      if (request.preloadedInspect) {
        void applyInspectResult(request.preloadedInspect);
      } else {
        setIsInspecting(true);
        void inspectAndRouteLocalPath(request.path);
      }
    } else {
      setDirectEntry(false);
      setStep('start');
      setHandledRequestId(request.id);
    }
  }, [request?.id]);

  // Escape key handler
  useEffect(() => {
    if (!request || folderPickerTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCloning && !isCreating && !isImporting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request, folderPickerTarget, isCloning, isCreating, isImporting, onClose]);

  const pickDirectory = async (
    target: 'browse-project' | 'clone-dest' | 'create-parent',
    _title: string,
    _initialPath?: string,
  ) => {
    if (window.go?.main?.App?.PickFolder) {
      try {
        const picked = await window.go.main.App.PickFolder();
        if (picked) {
          if (target === 'browse-project') {
            await inspectAndRouteLocalPath(picked);
          } else if (target === 'clone-dest') {
            setCloneDestination(picked);
            setCloneFolder(null);
            setCloneError(null);
          } else if (target === 'create-parent') {
            setCreateParent(picked);
            setCreateError(null);
          }
        }
        return;
      } catch {
        // Fallback to instant in-app folder picker modal
      }
    }
    setFolderPickerTarget(target);
  };

  const handleClone = async () => {
    const url = cloneUrl.trim();
    const dest = cloneDestination.trim();
    const folderOverride = cloneFolder?.name.trim();
    if (!url || !dest || isCloning) return;
    if (cloneFolder && !folderOverride) return;

    setIsCloning(true);
    setCloneError(null);
    try {
      const check: CloneTargetCheckResult = await api.checkCloneTarget({
        url,
        destination: dest,
        folder_name: folderOverride,
      });
      if (check.status === 'taken') {
        setCloneFolder({
          name: check.suggested_folder_name || check.folder_name,
          taken: {
            folderName: check.folder_name,
            reason: check.reason || 'not-empty',
          },
        });
        setIsCloning(false);
        return;
      }

      const prj = await api.cloneProject({
        url,
        destination: dest,
        folder_name: folderOverride,
      });
      qc.invalidateQueries({ queryKey: ['projects'] });
      onProjectAdded(prj);
      onClose();
    } catch (err: any) {
      setCloneError(err.message || 'Clone failed');
    } finally {
      setIsCloning(false);
    }
  };

  const handleCreateProject = async () => {
    const name = createName.trim();
    const parent = createParent.trim();
    if (!name || !parent || isCreating) return;

    setIsCreating(true);
    setCreateError(null);
    try {
      const prj = await api.createNewProject({
        parent_path: parent,
        name,
      });
      qc.invalidateQueries({ queryKey: ['projects'] });
      onProjectAdded(prj);
      onClose();
    } catch (err: any) {
      setCreateError(err.message || 'Failed to create project');
    } finally {
      setIsCreating(false);
    }
  };

  const handleConfirmNonGitFolder = async () => {
    if (!inspectResult?.selected_path || isImporting) return;
    setIsImporting(true);
    setImportError(null);
    try {
      const prj = await api.createProject(inspectResult.selected_path);
      qc.invalidateQueries({ queryKey: ['projects'] });
      onProjectAdded(prj);
      onClose();
    } catch (err: any) {
      setImportError(err.message || 'Failed to open folder');
    } finally {
      setIsImporting(false);
    }
  };

  const handleImportNested = async (mode: 'group' | 'separate' | 'folder') => {
    if (!inspectResult || isImporting) return;
    if (mode === 'folder') {
      setPendingImportMode('folder');
      await handleConfirmNonGitFolder();
      return;
    }
    const paths = Array.from(nestedSelectedPaths);
    if (paths.length === 0) return;

    setPendingImportMode(mode);
    setIsImporting(true);
    setImportError(null);
    try {
      const added: Project[] = [];
      for (const p of paths) {
        const prj = await api.createProject(p);
        added.push(prj);
      }
      qc.invalidateQueries({ queryKey: ['projects'] });
      const grp =
        mode === 'group'
          ? nestedGroupName.trim() ||
            inspectResult.selected_path.split(/[\\/]/).filter(Boolean).pop() ||
            'Group'
          : undefined;
      if (onProjectsBatchAdded && added.length > 0) {
        onProjectsBatchAdded(added, grp);
      } else if (added[0]) {
        onProjectAdded(added[0], grp);
      }
      onClose();
    } catch (err: any) {
      setImportError(err.message || 'Failed to import repositories');
    } finally {
      setIsImporting(false);
      setPendingImportMode(null);
    }
  };

  const defaultCreateParent = defaultsQ.data?.default_create_parent ?? '';
  const summaryParent = useMemo(
    () => formatCreateProjectParentSummary(createParent, defaultCreateParent),
    [createParent, defaultCreateParent],
  );
  const targetPathPreview = useMemo(() => {
    const name = createName.trim() || 'project-name';
    return createParent.trim() ? joinPath(createParent, name) : '';
  }, [createName, createParent]);

  if (!request) return null;

  // Never flash the previous step or 'Add a project' start step on the initial render frame
  // before the useEffect initializes the new request ID, or while a picked-path is still being inspected.
  if (handledRequestId !== request.id) {
    return null;
  }
  if (request.kind === 'picked-path' && (isInspecting || (!inspectResult && !importError))) {
    return null;
  }

  const canClone =
    Boolean(cloneUrl.trim()) &&
    Boolean(cloneDestination.trim()) &&
    (!cloneFolder || Boolean(cloneFolder.name.trim())) &&
    !isCloning;

  const canCreate =
    Boolean(createName.trim()) &&
    Boolean(createParent.trim()) &&
    defaultsQ.data?.git_available !== false &&
    !isCreating;

  const showBack = !directEntry && (step === 'clone' || step === 'create' || step === 'nested');

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center orca-backdrop p-4 select-none"
        onClick={() => {
          if (!isCloning && !isCreating && !isImporting) onClose();
        }}
      >
        <div
          className="relative w-full max-w-lg rounded-[10px] orca-dialog p-6 text-xs text-[#f0f0f0] space-y-4 overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Close 'X' button (hidden on Orca's 'Open as Folder' non-git dialog to match showCloseButton={false}) */}
          {step !== 'non-git' && (
            <button
              type="button"
              onClick={() => {
                if (!isCloning && !isCreating && !isImporting) onClose();
              }}
              className="absolute right-4 top-4 rounded-xs p-1 text-[#8a8a90] opacity-70 hover:opacity-100 hover:text-white transition-opacity cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          {/* Optional Back button when navigating from 'start' step */}
          {showBack && (
            <div className="-mt-1 flex min-h-5 items-center">
              <button
                type="button"
                onClick={() => setStep('start')}
                disabled={isCloning || isCreating || isImporting}
                className="inline-flex items-center gap-1 text-xs text-[#9e9ea6] hover:text-[#f0f0f2] transition-colors cursor-pointer disabled:opacity-40"
              >
                <ArrowLeft className="w-3 h-3" />
                <span>{t('common.back', 'Back')}</span>
              </button>
            </div>
          )}

          {/* STEP 1: START ('Add a project') */}
          {step === 'start' && (
            <>
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#f4f4f5]">
                  {t('addProject.startTitle', 'Add a project')}
                </h2>
                <p className="text-xs text-[#9e9ea6]">
                  {t('addProject.startSubtitle', 'Choose a local repository, clone from URL, or start a new project.')}
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <button
                  type="button"
                  onClick={() => void pickDirectory('browse-project', 'Select Project Folder')}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] px-3.5 py-3 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#141416] text-[#d4d4d8]">
                      <FolderOpen className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[#f4f4f5]">
                        {t('addProject.browseCardTitle', 'Browse folder')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90] truncate">
                        {t('addProject.browseCardDesc', 'Local project, Git repo, or folder with many repos')}
                      </div>
                    </div>
                  </div>
                  <kbd className="px-1.5 py-0.5 rounded border border-white/[0.12] bg-[#141416] text-[10px] font-mono text-[#9e9ea6]">
                    ⏎
                  </kbd>
                </button>

                <div className="space-y-1.5">
                  <p className="text-[10.5px] font-semibold uppercase tracking-wider text-[#7c7c85]">
                    {t('addProject.otherWays', 'Other ways to add')}
                  </p>
                  <div className="overflow-hidden rounded-lg border border-white/[0.1] bg-[#141416]/70 divide-y divide-white/[0.07]">
                    <button
                      type="button"
                      onClick={() => setStep('clone')}
                      className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <Globe className="w-4 h-4 text-[#9e9ea6] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[#e4e4e7]">
                          {t('addProject.cloneCardTitle', 'Clone from URL')}
                        </div>
                        <div className="text-[11px] text-[#8a8a90]">
                          {t('addProject.cloneCardDesc', 'Clone a remote Git repository')}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep('create')}
                      className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4 text-[#9e9ea6] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[#e4e4e7]">
                          {t('addProject.createCardTitle', 'Create new project')}
                        </div>
                        <div className="text-[11px] text-[#8a8a90]">
                          {t('addProject.createCardDesc', 'Start from an empty folder')}
                        </div>
                      </div>
                    </button>
                  </div>
                </div>

                {importError && <p className="text-[11px] text-red-400">{importError}</p>}
              </div>
            </>
          )}

          {/* STEP 2: EXACT ORCA 'Clone from URL' (AddRepoCloneStep.tsx) */}
          {step === 'clone' && (
            <>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold leading-none text-[#f4f4f5]">
                  {t('addProject.cloneTitle', 'Clone from URL')}
                </h2>
                <p className="text-xs text-[#9e9ea6]">
                  {t('addProject.cloneSubtitle', 'Enter the Git URL and choose where to clone it.')}
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-[#9e9ea6]">
                    {t('addProject.gitUrlLabel', 'Git URL')}
                  </label>
                  <input
                    value={cloneUrl}
                    onChange={(e) => {
                      setCloneUrl(e.target.value);
                      setCloneFolder(null);
                      setCloneError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canClone) {
                        e.preventDefault();
                        void handleClone();
                      }
                    }}
                    placeholder="https://github.com/user/repo.git"
                    disabled={isCloning}
                    autoFocus
                    spellCheck={false}
                    className="h-8 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 text-xs text-[#f4f4f5] placeholder:text-[#696970] focus:outline-none focus:border-white/[0.25]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-[#9e9ea6]">
                    {t('addProject.parentFolderLabel', 'Parent folder')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      value={cloneDestination}
                      onChange={(e) => {
                        setCloneDestination(e.target.value);
                        setCloneFolder(null);
                        setCloneError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canClone) {
                          e.preventDefault();
                          void handleClone();
                        }
                      }}
                      placeholder="/path/to/destination"
                      disabled={isCloning}
                      spellCheck={false}
                      className="h-8 flex-1 min-w-0 rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 text-xs text-[#f4f4f5] placeholder:text-[#696970] focus:outline-none focus:border-white/[0.25]"
                    />
                    <button
                      type="button"
                      disabled={isCloning}
                      onClick={() =>
                        void pickDirectory('clone-dest', 'Choose Parent Folder', cloneDestination)
                      }
                      title={t('addProject.chooseFolderTooltip', 'Choose folder')}
                      aria-label={t('addProject.chooseFolderTooltip', 'Choose folder')}
                      className="h-8 px-2.5 shrink-0 inline-flex items-center justify-center rounded-md border border-white/[0.12] bg-white/[0.03] hover:bg-white/[0.08] text-[#d4d4d8] transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <Folder className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Orca CloneFolderNameField: shown only when target folder is already taken */}
                {cloneFolder && (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-[#9e9ea6]">
                      {t('addProject.folderNameLabel', 'Folder name')}
                    </label>
                    <input
                      value={cloneFolder.name}
                      onChange={(e) => {
                        setCloneFolder((prev) => (prev ? { ...prev, name: e.target.value } : prev));
                        setCloneError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canClone) {
                          e.preventDefault();
                          void handleClone();
                        }
                      }}
                      disabled={isCloning}
                      autoFocus
                      spellCheck={false}
                      className="h-8 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 text-xs text-[#f4f4f5] focus:outline-none focus:border-white/[0.25]"
                    />
                    <p className="text-[11px] text-[#9e9ea6] leading-relaxed">
                      {cloneFolder.taken.reason === 'other-repository'
                        ? t(
                            'addProject.folderTakenByRepo',
                            '"{{name}}" in this folder is already a different repository, so this clone needs its own folder.',
                            { name: cloneFolder.taken.folderName },
                          )
                        : t(
                            'addProject.folderNotEmpty',
                            '"{{name}}" already exists in this folder, so this clone needs its own folder.',
                            { name: cloneFolder.taken.folderName },
                          )}
                    </p>
                  </div>
                )}

                {cloneError && <p className="text-[11px] text-red-400">{cloneError}</p>}

                <button
                  type="button"
                  onClick={() => void handleClone()}
                  disabled={!canClone}
                  className="h-9 w-full rounded-md bg-[#e5e5e5] hover:bg-white disabled:opacity-40 text-[#141416] text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-default"
                >
                  {isCloning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isCloning ? t('addProject.cloningBtn', 'Cloning...') : t('addProject.cloneBtn', 'Clone')}</span>
                </button>
              </div>
            </>
          )}

          {/* STEP 3: EXACT ORCA 'Create a new project' (AddRepoCreateStep.tsx) */}
          {step === 'create' && (
            <>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold leading-none text-[#f4f4f5]">
                  {t('addProject.createTitle', 'Create a new project')}
                </h2>
                <p className="text-xs text-[#9e9ea6]">
                  {t('addProject.createSubtitle', 'Name it and Tako will create a real project with sensible defaults.')}
                </p>
              </div>

              <div className="space-y-3.5 pt-1 min-w-0">
                <div className="space-y-1">
                  <label
                    htmlFor="create-project-name"
                    className="block text-[11px] font-medium text-[#9e9ea6]"
                  >
                    {t('addProject.nameLabel', 'Name')}
                  </label>
                  <input
                    id="create-project-name"
                    value={createName}
                    onChange={(e) => {
                      setCreateName(e.target.value);
                      setCreateError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canCreate) {
                        e.preventDefault();
                        void handleCreateProject();
                      }
                    }}
                    placeholder="my-project"
                    disabled={isCreating}
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-3 text-sm font-mono text-[#f4f4f5] placeholder:text-[#696970] focus:outline-none focus:border-white/[0.25]"
                  />
                </div>

                {/* Orca Collapsible Location Accordion Card */}
                <div className="min-w-0 rounded-md border border-white/[0.1] bg-white/[0.03]">
                  <button
                    type="button"
                    onClick={() => setCreateAdvancedOpen((v) => !v)}
                    aria-expanded={createAdvancedOpen}
                    className="flex w-full min-w-0 items-start gap-2.5 rounded-md px-3 py-2.5 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
                  >
                    <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/[0.1] bg-[#141416]/70 text-[#9e9ea6]">
                      <GitBranch className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-[#f0f0f2]">
                        {t('addProject.gitRepoIn', 'Git repository in {{parent}}', { parent: summaryParent })}
                      </p>
                      {defaultsQ.data?.git_available === false ? (
                        <p className="mt-0.5 text-[11px] text-red-400">
                          {t('addProject.gitRequiredError', 'Git is required to create a project.')}
                        </p>
                      ) : targetPathPreview ? (
                        <p
                          className="mt-0.5 truncate font-mono text-[11px] text-[#8a8a90]"
                          title={targetPathPreview}
                        >
                          {targetPathPreview}
                        </p>
                      ) : null}
                    </div>
                    <ChevronDown
                      className={`w-4 h-4 shrink-0 self-center text-[#8a8a90] transition-transform ${
                        createAdvancedOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {createAdvancedOpen && (
                    <div className="space-y-3 border-t border-white/[0.08] px-3 py-3">
                      <div className="space-y-1">
                        <span className="block text-[11px] font-medium text-[#9e9ea6]">
                          {t('addProject.locationLabel', 'Location')}
                        </span>
                        {createParent ? (
                          <div className="group flex items-center gap-2.5 rounded-md border border-white/[0.1] bg-[#101012]/70 h-11 min-w-0 px-3 text-sm">
                            <span
                              className="flex-1 min-w-0 truncate font-mono text-[12px] text-[#e4e4e7]"
                              title={createParent}
                            >
                              {createParent}
                            </span>
                            <button
                              type="button"
                              disabled={isCreating}
                              onClick={() =>
                                void pickDirectory(
                                  'create-parent',
                                  'Choose Parent Folder',
                                  createParent,
                                )
                              }
                              className="shrink-0 inline-flex items-center gap-1 text-[11px] text-[#9e9ea6] hover:text-white transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{t('common.change', 'Change')}</span>
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isCreating}
                            onClick={() =>
                              void pickDirectory('create-parent', 'Choose Parent Folder')
                            }
                            className="w-full h-11 px-3 rounded-md border border-white/[0.1] bg-[#101012]/70 hover:bg-white/[0.05] flex items-center justify-start gap-2.5 text-sm text-[#9e9ea6] cursor-pointer"
                          >
                            <span className="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-md border border-white/[0.08] bg-[#141416]">
                              <Folder className="w-3.5 h-3.5" />
                            </span>
                            <span>{t('addProject.chooseParentFolder', 'Choose parent folder...')}</span>
                          </button>
                        )}
                      </div>

                      {targetPathPreview && (
                        <p className="min-w-0 break-all rounded-md border border-white/[0.08] bg-[#101012]/60 px-2.5 py-2 font-mono text-[11px] text-[#9e9ea6]">
                          {targetPathPreview}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {createError && (
                  <p className="text-[11px] text-red-400" role="alert">
                    {createError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void handleCreateProject()}
                  disabled={!canCreate}
                  className="h-10 w-full rounded-md bg-[#e5e5e5] hover:bg-white disabled:opacity-40 text-[#141416] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-default"
                >
                  {isCreating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {isCreating
                      ? t('addProject.creatingBtn', 'Creating…')
                      : t('addProject.createProjectBtn', 'Create project')}
                  </span>
                </button>
              </div>
            </>
          )}

          {/* STEP 4: EXACT ORCA 'Import repositories from folder' (AddRepoNestedImportStep.tsx) */}
          {step === 'nested' && inspectResult && (
            <>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold leading-none text-[#f4f4f5]">
                  {t('addProject.nestedTitle', 'Import repositories from folder')}
                </h2>
                <p className="text-xs text-[#9e9ea6] truncate" title={inspectResult.selected_path}>
                  {inspectResult.repos.length === 1
                    ? t('addProject.nestedSubtitleOne', 'Found {{count}} repository in {{path}}.', {
                        count: 1,
                        path: inspectResult.selected_path,
                      })
                    : t('addProject.nestedSubtitleMany', 'Found {{count}} repositories in {{path}}.', {
                        count: inspectResult.repos.length,
                        path: inspectResult.selected_path,
                      })}
                </p>
              </div>

              <div className="flex flex-col gap-3 pt-1 min-w-0">
                {/* Orca NestedRepoChecklist */}
                <div className="flex max-h-60 flex-col overflow-hidden rounded-md border border-white/[0.1] bg-[#101012]/70">
                  <label className="flex items-center gap-2.5 bg-white/[0.03] hover:bg-white/[0.06] px-3 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={
                        inspectResult.repos.length > 0 &&
                        nestedSelectedPaths.size === inspectResult.repos.length
                      }
                      onChange={() => {
                        setNestedSelectedPaths((prev) =>
                          prev.size === inspectResult.repos.length
                            ? new Set()
                            : new Set(inspectResult.repos.map((r) => r.path)),
                        );
                      }}
                      className="w-3.5 h-3.5 rounded accent-[#e5e5e5] cursor-pointer"
                    />
                    <span className="text-[12.5px] font-semibold text-[#f0f0f2]">
                      {nestedSelectedPaths.size === inspectResult.repos.length
                        ? t('addProject.deselectAll', 'Deselect all')
                        : t('addProject.selectAll', 'Select all')}
                    </span>
                    <span className="ml-auto text-[11px] text-[#8a8a90]">
                      {t('addProject.selectedOfTotal', '{{selected}} of {{total}} selected', {
                        selected: nestedSelectedPaths.size,
                        total: inspectResult.repos.length,
                      })}
                    </span>
                  </label>

                  <ul className="overflow-y-auto divide-y divide-white/[0.07]">
                    {inspectResult.repos.map((repo) => {
                      const checked = nestedSelectedPaths.has(repo.path);
                      return (
                        <li key={repo.path}>
                          <label className="flex items-center gap-2.5 px-3 py-2 hover:bg-white/[0.05] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setNestedSelectedPaths((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(repo.path);
                                  else next.delete(repo.path);
                                  return next;
                                });
                              }}
                              className="w-3.5 h-3.5 rounded accent-[#e5e5e5] cursor-pointer"
                            />
                            <GitBranch className="w-3.5 h-3.5 shrink-0 text-[#8a8a90]" />
                            <span
                              className={`truncate text-[13px] font-medium ${
                                checked ? 'text-[#f0f0f2]' : 'text-[#8a8a90]'
                              }`}
                              title={repo.path}
                            >
                              {repo.display_name}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="space-y-1">
                  <p className="text-sm font-medium text-[#f0f0f2]">
                    {t('addProject.groupReposQuestion', 'Group these repositories?')}
                  </p>
                  <p className="text-xs text-[#9e9ea6] leading-relaxed">
                    {t(
                      'addProject.groupReposDesc',
                      'Choose this if these projects belong together — a monorepo, or just a set of related repos. Tako will group them in the sidebar.',
                    )}
                  </p>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={groupNameInputId}
                    className="block text-[11px] font-medium text-[#9e9ea6]"
                  >
                    {t('addProject.groupNameLabel', 'Group name')}
                  </label>
                  <input
                    id={groupNameInputId}
                    value={nestedGroupName}
                    onChange={(e) => setNestedGroupName(e.target.value)}
                    disabled={isImporting}
                    placeholder={
                      inspectResult.selected_path.split(/[\\/]/).filter(Boolean).pop() || 'Group'
                    }
                    className="h-9 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 text-xs text-[#f4f4f5] focus:outline-none focus:border-white/[0.25]"
                  />
                </div>

                {nestedSelectedPaths.size === 0 && (
                  <p className="text-xs text-[#9e9ea6]">
                    {t(
                      'addProject.noReposSelectedHint',
                      'No repositories are selected. Open the parent folder instead to use terminal and agents without Git features.',
                    )}
                  </p>
                )}

                {importError && <p className="text-[11px] text-red-400">{importError}</p>}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {nestedSelectedPaths.size === 0 && (
                    <button
                      type="button"
                      disabled={isImporting}
                      onClick={() => void handleImportNested('folder')}
                      className="px-3 py-1.5 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-[#f0f0f2] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isImporting && pendingImportMode === 'folder' && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      )}
                      <span>{t('addProject.openAsFolderBtn', 'Open as Folder')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isImporting || nestedSelectedPaths.size === 0}
                    onClick={() => void handleImportNested('separate')}
                    className="px-3 py-1.5 rounded-md border border-white/[0.12] bg-[#141416] hover:bg-white/[0.06] disabled:opacity-40 text-[#e4e4e7] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isImporting && pendingImportMode === 'separate' && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    <span>{t('addProject.importSeparatelyBtn', 'Import separately')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isImporting || nestedSelectedPaths.size === 0}
                    onClick={() => void handleImportNested('group')}
                    className="px-3.5 py-1.5 rounded-md bg-[#e5e5e5] hover:bg-white disabled:opacity-40 text-[#141416] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isImporting && pendingImportMode === 'group' && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    <span>{t('addProject.importAsGroupBtn', 'Yes, import as group')}</span>
                  </button>
                </div>
              </div>
            </>
          )}

          {/* STEP 5: EXACT ORCA 'Open as Folder' (NonGitFolderDialog.tsx) */}
          {step === 'non-git' && inspectResult && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold text-[#f4f4f5]">
                  {t('addProject.nonGitTitle', 'Open as Folder')}
                </h2>
                <p className="text-xs text-[#9e9ea6] leading-relaxed">
                  {t(
                    'addProject.nonGitDesc',
                    "This folder isn't a Git repository. You'll have the terminal and coding agents, but Git worktree features won't be available.",
                  )}
                  <span className="mt-2 block text-[#8a8a90]">
                    {t('addProject.checkedLocally', 'This path was checked locally.')}
                  </span>
                </p>
              </div>

              <div className="rounded-md border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-xs">
                <div className="break-all font-mono text-[#9e9ea6]">
                  {inspectResult.selected_path}
                </div>
              </div>

              {importError && <p className="text-[11px] text-red-400">{importError}</p>}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md border border-white/[0.12] bg-[#141416] hover:bg-white/[0.06] text-[#e4e4e7] text-xs font-medium cursor-pointer"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => void handleConfirmNonGitFolder()}
                  className="px-3.5 py-1.5 rounded-md bg-[#e5e5e5] hover:bg-white disabled:opacity-40 text-[#141416] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isImporting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('addProject.openAsFolderBtn', 'Open as Folder')}</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 6: ORCA 'Add Remote Host' Dialog (SSH / Remote Server / WSL distro) */}
          {step === 'remote-host' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-[#f4f4f5]">
                  {remoteHostMode === 'ssh'
                    ? 'Add SSH host'
                    : remoteHostMode === 'server'
                      ? 'Add remote server'
                      : 'Add WSL distro'}
                </h2>
                <p className="text-xs text-[#9e9ea6]">
                  {remoteHostMode === 'ssh'
                    ? 'Connect to an existing machine over SSH.'
                    : remoteHostMode === 'server'
                      ? 'Pair with a server running on another computer.'
                      : 'Run workspaces inside a local WSL 2 distribution.'}
                </p>
              </div>

              {remoteHostMode === 'ssh' ? (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-[#9e9ea6]">
                      Display name
                    </label>
                    <input
                      value={sshHostName}
                      onChange={(e) => setSshHostName(e.target.value)}
                      placeholder="My Dev Box"
                      autoFocus
                      className="h-8 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 text-xs text-[#f4f4f5] focus:outline-none focus:border-white/[0.25]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-[#9e9ea6]">
                      SSH destination
                    </label>
                    <input
                      value={sshTarget}
                      onChange={(e) => setSshTarget(e.target.value)}
                      placeholder="user@hostname"
                      spellCheck={false}
                      className="h-8 w-full rounded-md border border-white/[0.12] bg-white/[0.03] px-2.5 font-mono text-xs text-[#f4f4f5] focus:outline-none focus:border-white/[0.25]"
                    />
                  </div>
                </div>
              ) : remoteHostMode === 'wsl' ? (
                <div className="rounded-md border border-white/[0.09] bg-white/[0.03] p-3 text-xs text-[#9e9ea6] leading-relaxed">
                  You can browse WSL distributions directly via{' '}
                  <code className="font-mono text-[#e4e4e7]">\\wsl.localhost\</code> using{' '}
                  <strong className="text-[#f0f0f2]">Browse folder…</strong>.
                </div>
              ) : (
                <div className="rounded-md border border-white/[0.09] bg-white/[0.03] p-3 text-xs text-[#9e9ea6] leading-relaxed">
                  Tako Daemon is currently running on{' '}
                  <strong className="text-[#f0f0f2]">Local Windows</strong>. You can pair mobile or
                  remote browser clients from the <strong className="text-[#f0f0f2]">Remote</strong>{' '}
                  panel.
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md border border-white/[0.12] bg-[#141416] hover:bg-white/[0.06] text-[#e4e4e7] text-xs font-medium cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Fallback In-App Folder Picker Modal if native Win32 picker is unavailable (e.g. on Mobile Remote) */}
      <FolderPickerModal
        open={folderPickerTarget !== null}
        title={
          folderPickerTarget === 'clone-dest'
            ? 'Choose Parent Folder for Clone'
            : folderPickerTarget === 'create-parent'
              ? 'Choose Parent Folder for New Project'
              : 'Select Project Folder'
        }
        initialPath={
          folderPickerTarget === 'clone-dest'
            ? cloneDestination || undefined
            : folderPickerTarget === 'create-parent'
              ? createParent || undefined
              : undefined
        }
        onClose={() => setFolderPickerTarget(null)}
        onSelect={(picked) => {
          const target = folderPickerTarget;
          setFolderPickerTarget(null);
          if (target === 'browse-project') {
            void inspectAndRouteLocalPath(picked);
          } else if (target === 'clone-dest') {
            setCloneDestination(picked);
            setCloneFolder(null);
            setCloneError(null);
          } else if (target === 'create-parent') {
            setCreateParent(picked);
            setCreateError(null);
          }
        }}
      />
    </>
  );
};
