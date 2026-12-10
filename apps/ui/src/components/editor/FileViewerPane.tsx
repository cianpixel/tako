import {loadMonacoSurface} from '../../utils/editorPrewarm';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Code,
  Eye,
  FileCode2,
  FolderOpen,
  GitCompareArrows,
  Pencil,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { CsvPreviewSurface } from './CsvPreviewSurface';
import { getSavedDiffSideBySide } from './DiffViewerPane';
import { EditorHeaderBar } from './EditorHeaderBar';
import { ImagePreviewSurface } from './ImagePreviewSurface';
import { MarkdownPreviewSurface } from './MarkdownPreviewSurface';
import { MediaPreviewSurface } from './MediaPreviewSurface';
import { PdfPreviewSurface } from './PdfPreviewSurface';
import {
  formatFileBytes,
  isCsvFile,
  isHtmlFile,
  isMarkdownFile,
  isMediaFile,
  isPdfFile,
  isRasterImageFile,
  isSvgFile,
} from './syntax';

const LazyMonacoSurface=React.lazy(loadMonacoSurface);
const LazyRichMarkdownEditor = React.lazy(() => import('./RichMarkdownEditor'));

type FileViewMode = 'source' | 'preview' | 'rich' | 'changes';

function defaultModeForFile(filePath: string, hasRevealLine: boolean): FileViewMode {
  if (hasRevealLine) return 'source';
  if (isSvgFile(filePath) || isCsvFile(filePath)) return 'preview';
  return 'source';
}

export interface FileViewerPaneProps {
  cwd: string;
  filePath: string;
  active: boolean;
  revealLine?: number;
  revealColumn?: number;
  revealNonce?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onPromotePermanent?: () => void;
  onOpenFile?: (cwd: string, filePath: string) => void;
}

export const FileViewerPane: React.FC<FileViewerPaneProps> = ({
  cwd,
  filePath,
  active,
  revealLine,
  revealColumn,
  revealNonce,
  onDirtyChange,
  onPromotePermanent,
  onOpenFile,
}) => {
  const queryClient = useQueryClient();

  const isRasterImage = useMemo(() => isRasterImageFile(filePath), [filePath]);
  const isSvg = useMemo(() => isSvgFile(filePath), [filePath]);
  const isMedia = useMemo(() => isMediaFile(filePath), [filePath]);
  const isPdf = useMemo(() => isPdfFile(filePath), [filePath]);
  const isCsv = useMemo(() => isCsvFile(filePath), [filePath]);
  const isMarkdown = useMemo(() => isMarkdownFile(filePath), [filePath]);
  const isHtml = useMemo(() => isHtmlFile(filePath), [filePath]);

  const isDirectRawSurface = isRasterImage || isMedia || isPdf;
  const canPreview = isSvg || isCsv || isMarkdown || isHtml;

  const [viewMode, setViewMode] = useState<FileViewMode>(() =>
    defaultModeForFile(filePath, Boolean(revealLine && revealLine > 0)),
  );
  const [wordWrap, setWordWrap] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);

  // Editing & disk precondition state
  const [draftContent, setDraftContent] = useState<string>('');
  const [baselineMtimeMs, setBaselineMtimeMs] = useState<number | undefined>(undefined);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [diskConflict, setDiskConflict] = useState(false);

  // Reset mode & dirty tracking when switching file path
  useEffect(() => {
    setViewMode(defaultModeForFile(filePath, Boolean(revealLine && revealLine > 0)));
    setIsDirty(false);
    setSaveError(null);
    setDiskConflict(false);
    setBaselineMtimeMs(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, filePath]);

  // Switch to source view when jumping to a specific line from search
  useEffect(() => {
    if (revealLine && revealLine > 0 && !isDirectRawSurface) {
      setViewMode('source');
    }
  }, [revealLine, revealNonce, isDirectRawSurface]);

  const fileQ = useQuery({
    queryKey: ['workspace-file', cwd, filePath],
    queryFn: () => api.workspaceFile(cwd, filePath),
    staleTime: 15_000,
    enabled: Boolean(cwd && filePath && !isDirectRawSurface),
  });

  const changesQ = useQuery({
    queryKey: ['workspace-git-file-diff', cwd, filePath, false, false, false, '', '', 'omitPatch', '', '', ''],
    queryFn: () =>
      api.workspaceGitFileDiff(cwd, filePath, {
        staged: false,
        untracked: false,
        committed: false,
        omitPatch: true,
      }),
    staleTime: 15_000,
    enabled: Boolean(cwd && filePath && !isDirectRawSurface && viewMode === 'changes'),
  });

  // Sync clean buffer & mtime when loaded from disk
  useEffect(() => {
    if (!fileQ.data) return;
    if (!isDirty) {
      setDraftContent(fileQ.data.content);
      setBaselineMtimeMs(fileQ.data.mtime_ms);
    } else if (
      baselineMtimeMs !== undefined &&
      fileQ.data.mtime_ms !== undefined &&
      fileQ.data.mtime_ms !== baselineMtimeMs &&
      fileQ.data.content !== draftContent
    ) {
      setDiskConflict(true);
    }
  }, [fileQ.data, isDirty, baselineMtimeMs, draftContent]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const content = isDirty ? draftContent : (fileQ.data?.content ?? '');
  const isTruncated = Boolean(fileQ.data?.truncated);

  const handleSave = useCallback(
    async (force = false) => {
      if ((!isDirty && !force) || isSaving || isTruncated) return;
      setIsSaving(true);
      setSaveError(null);
      try {
        const res = await api.workspaceWriteFile(cwd, filePath, draftContent, {
          expectedMtimeMs: baselineMtimeMs,
          force,
        });
        if (res.mtime_ms !== undefined) {
          setBaselineMtimeMs(res.mtime_ms);
        }
        setDiskConflict(false);
        setIsDirty(false);
        await queryClient.invalidateQueries({ queryKey: ['workspace-file', cwd, filePath] });
        await queryClient.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
        await queryClient.invalidateQueries({ queryKey: ['workspace-git-file-diff', cwd, filePath] });
      } catch (err) {
        const apiErr = err as Error & { status?: number; code?: string };
        if (apiErr?.code === 'DISK_CONFLICT' || apiErr?.status === 409) {
          setDiskConflict(true);
        } else {
          setSaveError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setIsSaving(false);
      }
    },
    [cwd, filePath, draftContent, baselineMtimeMs, isDirty, isSaving, isTruncated, queryClient],
  );

  const handleReloadFromDisk = useCallback(async () => {
    setIsDirty(false);
    setDiskConflict(false);
    setSaveError(null);
    const refreshed = await fileQ.refetch();
    if (refreshed.data) {
      setDraftContent(refreshed.data.content);
      setBaselineMtimeMs(refreshed.data.mtime_ms);
    }
  }, [fileQ]);

  const handleRevertDraft = useCallback(() => {
    if (!fileQ.data) return;
    setDraftContent(fileQ.data.content);
    setBaselineMtimeMs(fileQ.data.mtime_ms);
    setIsDirty(false);
    setDiskConflict(false);
    setSaveError(null);
  }, [fileQ.data]);

  // Global tab shortcuts: Ctrl+S (when in Preview/Changes too) and Alt+Z (Word Wrap)
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        if (!isDirectRawSurface) {
          e.preventDefault();
          if (isDirty) void handleSave(false);
        }
      } else if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        setWordWrap((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, isDirectRawSurface, isDirty, handleSave]);

  const handleEditorChange = useCallback(
    (next: string) => {
      setDraftContent(next);
      const dirty = next !== (fileQ.data?.content ?? '');
      setIsDirty(dirty);
      if (dirty) {
        onPromotePermanent?.();
      }
    },
    [fileQ.data?.content, onPromotePermanent],
  );

  return (
    <div className="flex flex-col h-full w-full min-h-0 bg-[#171717] text-[#e5e5e5]">
      <EditorHeaderBar
        cwd={cwd}
        filePath={filePath}
        wordWrap={wordWrap}
        onToggleWordWrap={() => setWordWrap((v) => !v)}
        showWhitespace={showWhitespace}
        onToggleShowWhitespace={() => setShowWhitespace((v) => !v)}
        leftExtra={
          <div className="flex items-center gap-1.5 shrink-0">
            {isDirty && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                Unsaved
              </span>
            )}
            {isTruncated && (
              <span
                title="Files larger than 2 MB open in read-only mode to prevent partial overwrites"
                className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300"
              >
                Read-only (&gt;2 MB)
              </span>
            )}
          </div>
        }
        rightControls={
          !isDirectRawSurface && !fileQ.data?.is_binary ? (
            <>
              <div className="inline-flex items-center rounded bg-white/[0.05] p-0.5 border border-white/[0.06]">
                {isMarkdown && <button type="button" onClick={() => setViewMode('rich')} title="Visual Markdown editor" aria-label="Visual Markdown editor" aria-pressed={viewMode === 'rich'} className={`h-6 w-7 inline-flex items-center justify-center rounded cursor-pointer ${viewMode === 'rich' ? 'bg-white/[0.12] text-[#f5f5f5]' : 'text-[#a3a3a3] hover:text-[#e5e5e5]'}`}><Pencil className="size-3.5" /></button>}
                {canPreview && (
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    title="Rendered preview"
                    aria-label="Rendered preview"
                    className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                      viewMode === 'preview'
                        ? 'bg-white/[0.12] text-[#f5f5f5]'
                        : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                    }`}
                  >
                    <Eye className="w-3 h-3" />
                    {!isMarkdown && <span>Preview</span>}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  title="Code editor (Monaco)"
                  aria-label="Code editor (Monaco)"
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${isMarkdown ? 'order-first' : ''} ${
                    viewMode === 'source'
                      ? 'bg-white/[0.12] text-[#f5f5f5]'
                      : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Code className="w-3 h-3" />
                  {!isMarkdown && <span>Source</span>}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode((m) => (m === 'changes' ? 'source' : 'changes'))}
                  title="Compare working copy against Git"
                  aria-label="Compare working copy against Git"
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                    viewMode === 'changes'
                      ? 'bg-white/[0.12] text-[#f5f5f5]'
                      : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <GitCompareArrows className="w-3 h-3" />
                  {!isMarkdown && <span>Changes</span>}
                </button>
              </div>

              {isDirty && (
                <>
                  <button
                    type="button"
                    onClick={handleRevertDraft}
                    disabled={isSaving}
                    title="Discard unsaved edits"
                    className="h-6 px-1.5 inline-flex items-center gap-1 rounded text-[11px] text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSave(false)}
                    disabled={isSaving}
                    title="Save file (Ctrl+S)"
                    className="h-6 px-2 inline-flex items-center gap-1 rounded bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3 h-3" />
                    <span>{isSaving ? 'Saving…' : 'Save'}</span>
                  </button>
                </>
              )}
            </>
          ) : null
        }
      />

      {diskConflict && (
        <div className="px-3.5 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">
              This file was modified on disk outside the editor. Reload disk changes or overwrite?
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleReloadFromDisk()}
              className="px-2 py-0.5 rounded bg-white/[0.1] hover:bg-white/[0.18] text-[#f5f5f5] cursor-pointer"
            >
              Reload Disk
            </button>
            <button
              type="button"
              onClick={() => void handleSave(true)}
              className="px-2 py-0.5 rounded bg-amber-500/30 hover:bg-amber-500/45 text-amber-100 font-medium cursor-pointer"
            >
              Overwrite
            </button>
          </div>
        </div>
      )}

      {saveError && (
        <div className="px-3.5 py-1.5 bg-red-500/15 border-b border-red-500/30 text-[11px] text-red-300 flex items-center justify-between shrink-0">
          <span>Save failed: {saveError}</span>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            className="text-red-200 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body surface */}
      {isRasterImage ? (
        <ImagePreviewSurface src={api.workspaceFileRawUrl(cwd, filePath)} filePath={filePath} />
      ) : isMedia ? (
        <MediaPreviewSurface cwd={cwd} filePath={filePath} />
      ) : isPdf ? (
        <PdfPreviewSurface cwd={cwd} filePath={filePath} />
      ) : fileQ.isLoading ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
          Loading file…
        </div>
      ) : fileQ.isError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-red-400">
          <span>Failed to read file: {(fileQ.error as Error)?.message || 'Unknown error'}</span>
          <button
            type="button"
            onClick={() => void fileQ.refetch()}
            className="px-2.5 py-1 rounded bg-white/[0.08] text-[#e5e5e5] hover:bg-white/[0.12] cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : fileQ.data?.is_binary ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-4">
          <FileCode2 className="w-9 h-9 text-[#525252]" />
          <div className="text-xs font-medium text-[#d4d4d4]">Binary file — cannot display as text</div>
          <div className="text-[11px] text-[#737373]">{formatFileBytes(fileQ.data.size)}</div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void api.workspaceDesktopAction(cwd, [filePath], 'open').catch(() => {})}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.1] hover:bg-white/[0.16] text-xs text-[#f5f5f5] cursor-pointer"
            >
              <span>Open in Default App</span>
            </button>
            <button
              type="button"
              onClick={() => void api.workspaceReveal(cwd, filePath).catch(() => {})}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/[0.1] hover:bg-white/[0.08] text-xs text-[#e5e5e5] cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Reveal in File Explorer</span>
            </button>
          </div>
        </div>
      ) : viewMode === 'changes' ? (
        changesQ.isLoading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
            Loading changes…
          </div>
        ) : changesQ.data ? (
          (() => {
            const effectiveModified = isDirty ? draftContent : (changesQ.data.modified || content);
            const effectiveOriginal = changesQ.data.original || '';
            if (effectiveOriginal === effectiveModified && !changesQ.data.unified_diff) {
              return (
                <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
                  No uncommitted changes for this file.
                </div>
              );
            }
            return (
              <Suspense
                fallback={
                  <div className="flex-1 flex items-center justify-center text-xs text-[#737373] bg-[#141414]">
                    Loading diff editor…
                  </div>
                }
              >
                <LazyMonacoSurface
                  kind="diff"
                  cwd={cwd}
                  filePath={filePath}
                  originalPath={changesQ.data.original_path}
                  original={effectiveOriginal}
                  modified={effectiveModified}
                  sideBySide={getSavedDiffSideBySide()}
                  wordWrap={wordWrap}
                  showWhitespace={showWhitespace}
                  collapseUnchanged={true}
                />
              </Suspense>
            );
          })()
        ) : (
          <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
            No uncommitted changes for this file.
          </div>
        )
      ) : viewMode === 'rich' && isMarkdown && content.length > 262144 ? (
        <div className="flex-1 p-5 text-sm text-[#ccc]" role="status">
          This file is too large for the visual editor. Use Source to edit it.
          <button type="button" onClick={() => setViewMode('source')} className="ml-3 rounded border border-white/20 px-2 py-1 hover:bg-white/10">Open Source</button>
        </div>
      ) : viewMode === 'rich' && isMarkdown ? (
        <Suspense fallback={<div className="flex-1 p-4 text-xs text-[#999]">Loading editor…</div>}>
          <LazyRichMarkdownEditor key={`${cwd}:${filePath}`} cwd={cwd} filePath={filePath} content={content} dirty={isDirty} readOnly={isTruncated} onChange={handleEditorChange} onSource={() => setViewMode('source')} />
        </Suspense>
      ) : viewMode === 'preview' && isSvg ? (
        <ImagePreviewSurface
          src={api.workspaceFileRawUrl(cwd, filePath)}
          svgContent={content}
          filePath={filePath}
          fileSize={fileQ.data?.size}
        />
      ) : viewMode === 'preview' && isCsv ? (
        <CsvPreviewSurface content={content} filePath={filePath} />
      ) : viewMode === 'preview' && isMarkdown ? (
        <MarkdownPreviewSurface
          content={content}
          cwd={cwd}
          filePath={filePath}
          onOpenWorkspaceFile={
            onOpenFile ? (relPath) => onOpenFile(cwd, relPath) : undefined
          }
        />
      ) : viewMode === 'preview' && isHtml ? (
        <iframe
          title={filePath}
          sandbox="allow-scripts"
          srcDoc={content}
          className="flex-1 w-full border-0 bg-white"
        />
      ) : (
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center text-xs text-[#737373] bg-[#141414]">
              Loading editor…
            </div>
          }
        >
          <LazyMonacoSurface
            kind="code"
            cwd={cwd}
            filePath={filePath}
            value={content}
            onChange={handleEditorChange}
            onSave={() => void handleSave(false)}
            readOnly={isTruncated}
            wordWrap={wordWrap}
            showWhitespace={showWhitespace}
            revealLine={revealLine}
            revealColumn={revealColumn}
            revealNonce={revealNonce}
          />
        </Suspense>
      )}
    </div>
  );
};
