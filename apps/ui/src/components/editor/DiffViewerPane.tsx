import {loadMonacoSurface} from '../../utils/editorPrewarm';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Code,
  Columns2,
  Eye,
  FileCode2,
  FileText,
  Rows2,
  UnfoldVertical,
} from 'lucide-react';
import { api, type GitFileDiffResponse } from '../../api/client';
import { buildDiffModel, type SplitDiffRow, type UnifiedDiffRow } from './diffEngine';
import { EditorHeaderBar } from './EditorHeaderBar';
import { ImageDiffSurface } from './ImagePreviewSurface';
import { MarkdownPreviewSurface } from './MarkdownPreviewSurface';
import { MediaPreviewSurface } from './MediaPreviewSurface';
import type { MonacoDiffHandle } from './MonacoCodeSurface';
import { PdfPreviewSurface } from './PdfPreviewSurface';
import {
  detectLanguage,
  isMarkdownFile,
  isMediaFile,
  isPdfFile,
  isSvgFile,
  renderSyntaxLine,
} from './syntax';
import type { DiffSourceKind } from './types';

const LazyMonacoSurface=React.lazy(loadMonacoSurface);

const DIFF_VIEW_MODE_KEY = 'tako_diff_side_by_side_v1';
const DIFF_ROW_HEIGHT = 20;

function DeletedFilePreview() {
  return <div className="flex flex-1 items-center justify-center p-6 text-xs text-[#737373]">Modified: (deleted)</div>;
}

export function getSavedDiffSideBySide(): boolean {
  try {
    const v = localStorage.getItem(DIFF_VIEW_MODE_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

export function saveDiffSideBySide(sideBySide: boolean): void {
  try {
    localStorage.setItem(DIFF_VIEW_MODE_KEY, sideBySide ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export interface EmbeddedDiffBodyProps {
  cwd: string;
  filePath: string;
  diffData: GitFileDiffResponse;
  sideBySide: boolean;
  wordWrap: boolean;
  showWhitespace: boolean;
  collapseUnchanged: boolean;
  /** When embedded inside CombinedDiffPane, render inline without nested fixed scroll viewport if small, or capped height */
  embedded?: boolean;
  activeChangeIdx?: number;
  scrollToChangeTrigger?: number;
  onTotalChangesChange?: (total: number) => void;
}

export const EmbeddedDiffBody: React.FC<EmbeddedDiffBodyProps> = ({
  cwd,
  filePath,
  diffData,
  sideBySide,
  wordWrap,
  showWhitespace,
  collapseUnchanged,
  embedded = false,
  activeChangeIdx = 0,
  scrollToChangeTrigger = 0,
  onTotalChangesChange,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const scrollParentRef = useRef<HTMLDivElement>(null);
  const lang = useMemo(() => detectLanguage(filePath), [filePath]);

  // Reset expanded collapses when file or collapse toggle changes
  useEffect(() => {
    setExpandedIds(new Set());
  }, [filePath, collapseUnchanged, diffData.original_ref, diffData.modified_ref]);

  const model = useMemo(
    () =>
      buildDiffModel(
        diffData.original || '',
        diffData.modified || '',
        diffData.unified_diff || '',
        collapseUnchanged,
        expandedIds,
      ),
    [diffData.original, diffData.modified, diffData.unified_diff, collapseUnchanged, expandedIds],
  );

  useEffect(() => {
    onTotalChangesChange?.(model.totalChanges);
  }, [model.totalChanges, onTotalChangesChange]);

  const rows = sideBySide ? model.splitRows : model.unifiedRows;
  const changeIndices = sideBySide ? model.changeRowIndicesSplit : model.changeRowIndicesUnified;

  const virtualizer = useVirtualizer({
    count: embedded ? 0 : rows.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => DIFF_ROW_HEIGHT,
    overscan: 24,
  });

  useEffect(() => {
    if (embedded || scrollToChangeTrigger === 0) return;
    const rowIndex = changeIndices[activeChangeIdx];
    if (rowIndex !== undefined) {
      virtualizer.scrollToIndex(rowIndex, { align: 'center' });
    }
  }, [activeChangeIdx, scrollToChangeTrigger, changeIndices, virtualizer, embedded]);

  const expandBlock = useCallback((collapseId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(collapseId);
      return next;
    });
  }, []);

  if (diffData.is_image && diffData.is_binary) {
    const origUrl = diffData.original_ref
      ? api.workspaceFileRawUrl(cwd, diffData.original_path || filePath, diffData.original_ref)
      : undefined;
    const modUrl =
      diffData.modified_ref !== undefined
        ? api.workspaceFileRawUrl(cwd, filePath, diffData.modified_ref || undefined)
        : undefined;
    return <ImageDiffSurface originalSrc={origUrl} modifiedSrc={modUrl} sideBySide={sideBySide} />;
  }

  if (isMediaFile(filePath) || isPdfFile(filePath)) {
    if (diffData.modified_ref === undefined) return <DeletedFilePreview />;
    const modUrl = api.workspaceFileRawUrl(cwd, filePath, diffData.modified_ref || undefined);
    return isMediaFile(filePath)
      ? <MediaPreviewSurface cwd={cwd} filePath={filePath} src={modUrl} />
      : <PdfPreviewSurface cwd={cwd} filePath={filePath} src={modUrl} />;
  }

  if (diffData.is_binary) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4 text-center text-[#737373] gap-2">
        <FileCode2 className="w-7 h-7 opacity-40" />
        <div className="text-xs font-medium text-[#a3a3a3]">Binary file changed</div>
        <div className="text-[11px]">Text diff is unavailable for this file.</div>
      </div>
    );
  }

  if (diffData.too_large || model.isLargeFallback) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4 text-center text-[#a3a3a3] gap-2">
        <AlertTriangle className="w-6 h-6 text-amber-400" />
        <div className="text-xs font-medium text-[#e5e5e5]">Diff too large to render inline</div>
        <div className="text-[11px] text-[#737373]">
          +{diffData.additions} / -{diffData.deletions} lines changed. Open the file directly or inspect via git CLI.
        </div>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="flex items-center justify-center py-10 text-xs text-[#737373]">
        No changes to display.
      </div>
    );
  }

  const renderUnifiedRow = (row: UnifiedDiffRow, idx: number, style?: React.CSSProperties) => {
    if (row.kind === 'collapsed') {
      return (
        <div
          key={`u-${idx}`}
          style={style}
          className="flex items-center px-3 bg-[#1d222b] border-y border-white/[0.05] text-[11px] text-sky-400/90 hover:bg-[#232a36] cursor-pointer select-none"
          onClick={() => row.collapseId && expandBlock(row.collapseId)}
        >
          <UnfoldVertical className="w-3 h-3 mr-2 shrink-0" />
          <span>Show {row.collapsedCount} unchanged lines</span>
        </div>
      );
    }

    const bg =
      row.kind === 'add'
        ? 'bg-emerald-500/[0.13]'
        : row.kind === 'del'
          ? 'bg-red-500/[0.14]'
          : '';
    const gutterBg =
      row.kind === 'add'
        ? 'bg-emerald-500/[0.18] text-emerald-300/80'
        : row.kind === 'del'
          ? 'bg-red-500/[0.18] text-red-300/80'
          : 'text-[#525252]';
    const marker = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
    const markerColor =
      row.kind === 'add'
        ? 'text-emerald-400'
        : row.kind === 'del'
          ? 'text-red-400'
          : 'text-transparent';

    return (
      <div
        key={`u-${idx}`}
        style={style}
        className={`flex items-stretch font-mono text-[12px] leading-[20px] ${bg}`}
      >
        <span className={`w-11 shrink-0 text-right pr-2 select-none tabular-nums text-[11px] ${gutterBg}`}>
          {row.oldLine ?? ''}
        </span>
        <span className={`w-11 shrink-0 text-right pr-2 select-none tabular-nums text-[11px] border-r border-white/[0.06] ${gutterBg}`}>
          {row.newLine ?? ''}
        </span>
        <span className={`w-5 shrink-0 text-center select-none font-semibold ${markerColor}`}>
          {marker}
        </span>
        <span
          className={`flex-1 pr-4 text-[#d4d4d4] ${
            wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
          }`}
        >
          {renderSyntaxLine(row.text, lang, { showWhitespace })}
        </span>
      </div>
    );
  };

  const renderSplitRow = (row: SplitDiffRow, idx: number, style?: React.CSSProperties) => {
    if (row.kind === 'collapsed') {
      return (
        <div
          key={`s-${idx}`}
          style={style}
          className="flex items-center px-3 bg-[#1d222b] border-y border-white/[0.05] text-[11px] text-sky-400/90 hover:bg-[#232a36] cursor-pointer select-none"
          onClick={() => row.collapseId && expandBlock(row.collapseId)}
        >
          <UnfoldVertical className="w-3 h-3 mr-2 shrink-0" />
          <span>Show {row.collapsedCount} unchanged lines</span>
        </div>
      );
    }

    const leftBg =
      row.left?.type === 'del'
        ? 'bg-red-500/[0.14]'
        : !row.left
          ? 'bg-white/[0.02]'
          : '';
    const rightBg =
      row.right?.type === 'add'
        ? 'bg-emerald-500/[0.13]'
        : !row.right
          ? 'bg-white/[0.02]'
          : '';

    return (
      <div
        key={`s-${idx}`}
        style={style}
        className="grid grid-cols-2 font-mono text-[12px] leading-[20px]"
      >
        {/* Left (Original) */}
        <div className={`flex items-stretch min-w-0 border-r border-white/[0.08] overflow-hidden ${leftBg}`}>
          <span
            className={`w-11 shrink-0 text-right pr-2 select-none tabular-nums text-[11px] border-r border-white/[0.05] ${
              row.left?.type === 'del' ? 'bg-red-500/[0.18] text-red-300/80' : 'text-[#525252]'
            }`}
          >
            {row.left?.line ?? ''}
          </span>
          <span className="w-4 shrink-0 text-center select-none text-red-400">
            {row.left?.type === 'del' ? '-' : ''}
          </span>
          <span
            className={`flex-1 min-w-0 pr-3 text-[#d4d4d4] ${
              wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre overflow-hidden text-ellipsis'
            }`}
          >
            {row.left
              ? renderSyntaxLine(row.left.text, lang, {
                  showWhitespace,
                  highlightRanges: row.left.highlights,
                })
              : '\u00a0'}
          </span>
        </div>

        {/* Right (Modified) */}
        <div className={`flex items-stretch min-w-0 overflow-hidden ${rightBg}`}>
          <span
            className={`w-11 shrink-0 text-right pr-2 select-none tabular-nums text-[11px] border-r border-white/[0.05] ${
              row.right?.type === 'add' ? 'bg-emerald-500/[0.18] text-emerald-300/80' : 'text-[#525252]'
            }`}
          >
            {row.right?.line ?? ''}
          </span>
          <span className="w-4 shrink-0 text-center select-none text-emerald-400">
            {row.right?.type === 'add' ? '+' : ''}
          </span>
          <span
            className={`flex-1 min-w-0 pr-3 text-[#d4d4d4] ${
              wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre overflow-hidden text-ellipsis'
            }`}
          >
            {row.right
              ? renderSyntaxLine(row.right.text, lang, {
                  showWhitespace,
                  highlightRanges: row.right.highlights,
                })
              : '\u00a0'}
          </span>
        </div>
      </div>
    );
  };

  // Embedded mode (inside CombinedDiffPane): render bounded rows directly so the outer container scrolls smoothly
  if (embedded) {
    const cap = 400;
    const truncated = rows.length > cap;
    const visible = truncated ? rows.slice(0, cap) : rows;
    return (
      <div className="bg-[#141414] overflow-x-auto">
        {sideBySide
          ? (visible as SplitDiffRow[]).map((r, i) => renderSplitRow(r, i))
          : (visible as UnifiedDiffRow[]).map((r, i) => renderUnifiedRow(r, i))}
        {truncated && (
          <div className="px-4 py-2 text-[11px] text-[#a3a3a3] bg-[#1a1a1a] border-t border-white/[0.06]">
            Showing first {cap} of {rows.length} diff rows. Click the file header to open full diff.
          </div>
        )}
      </div>
    );
  }

  // Standalone full-height virtualized fallback
  const virtualItems = virtualizer.getVirtualItems();
  return (
    <div ref={scrollParentRef} className="flex-1 min-h-0 overflow-auto bg-[#141414]">
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualItems.map((vItem) => {
          const style: React.CSSProperties = {
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: `${vItem.size}px`,
            transform: `translateY(${vItem.start}px)`,
          };
          if (sideBySide) {
            return renderSplitRow(model.splitRows[vItem.index], vItem.index, style);
          }
          return renderUnifiedRow(model.unifiedRows[vItem.index], vItem.index, style);
        })}
      </div>
    </div>
  );
};

export interface DiffViewerPaneProps {
  cwd: string;
  filePath: string;
  diffSource: DiffSourceKind;
  active: boolean;
  onOpenFile?: (cwd: string, filePath: string) => void;
  originalPath?: string;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
}

export const DiffViewerPane: React.FC<DiffViewerPaneProps> = ({
  cwd,
  filePath,
  diffSource,
  active,
  onOpenFile,
  originalPath,
  baseRef,
  commit,
  baseOID,
  headOID,
}) => {
  const isSvg = useMemo(() => isSvgFile(filePath), [filePath]);
  const isMarkdown = useMemo(() => isMarkdownFile(filePath), [filePath]);
  const isMedia = useMemo(() => isMediaFile(filePath), [filePath]);
  const isPdf = useMemo(() => isPdfFile(filePath), [filePath]);

  const [sideBySide, setSideBySide] = useState<boolean>(getSavedDiffSideBySide);
  const [wordWrap, setWordWrap] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [collapseUnchanged, setCollapseUnchanged] = useState(true);
  const [totalChanges, setTotalChanges] = useState(0);
  const [previewMode, setPreviewMode] = useState<boolean>(() => isSvg);

  const monacoDiffRef = useRef<MonacoDiffHandle | null>(null);

  useEffect(() => {
    setPreviewMode(isSvgFile(filePath));
    setTotalChanges(0);
  }, [cwd, filePath]);

  const staged = diffSource === 'staged';
  const untracked = diffSource === 'untracked';
  const committed = diffSource === 'committed';

  const diffQ = useQuery({
    // File kind and raw preview refs belong to this exact comparison. Reusing
    // another key's data while loading can label text/images as binary files.
    queryKey: [
      'workspace-git-file-diff',
      cwd,
      filePath,
      staged,
      untracked,
      committed,
      baseRef || '',
      commit || '',
      'omitPatch',
      originalPath || '',
      baseOID || '',
      headOID || '',
    ],
    queryFn: () =>
      api.workspaceGitFileDiff(cwd, filePath, {
        staged,
        untracked,
        committed,
        originalPath,
        baseRef,
        commit,
        baseOID,
        headOID,
        omitPatch: true,
      }),
    staleTime: committed && commit ? Infinity : 20_000,
    enabled: Boolean(cwd && filePath),
  });

  const handleToggleSideBySide = useCallback(() => {
    setSideBySide((prev) => {
      const next = !prev;
      saveDiffSideBySide(next);
      return next;
    });
  }, []);

  const jumpChange = useCallback((delta: number) => {
    if (delta > 0) {
      monacoDiffRef.current?.goToNextChange();
    } else {
      monacoDiffRef.current?.goToPrevChange();
    }
  }, []);

  // Keyboard shortcuts: F7 / Shift+F7 (Next/Prev change), Alt+Z (Word Wrap)
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F7') {
        e.preventDefault();
        jumpChange(e.shiftKey ? -1 : 1);
      } else if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        setWordWrap((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, jumpChange]);

  const sourceLabel =
    diffSource === 'staged'
      ? 'Staged'
      : diffSource === 'untracked'
        ? 'Untracked'
        : diffSource === 'committed'
          ? 'Committed'
          : 'Unstaged';

  const canToggleVisualPreview = (isSvg || isMarkdown) && Boolean(diffQ.data && !diffQ.data.is_binary);

  const renderDiffSurface = (diffData: GitFileDiffResponse) => {
    const origUrl = diffData.original_ref
      ? api.workspaceFileRawUrl(cwd, diffData.original_path || filePath, diffData.original_ref)
      : undefined;
    const modUrl =
      diffData.modified_ref !== undefined
        ? api.workspaceFileRawUrl(cwd, filePath, diffData.modified_ref || undefined)
        : undefined;

    if ((diffData.is_image && diffData.is_binary) || (isSvg && previewMode)) {
      return <ImageDiffSurface originalSrc={origUrl} modifiedSrc={modUrl} sideBySide={sideBySide} />;
    }

    if (isMarkdown && previewMode && !diffData.is_binary) {
      return (
        <MarkdownPreviewSurface
          content={diffData.modified || ''}
          cwd={cwd}
          filePath={filePath}
          onOpenWorkspaceFile={onOpenFile ? (rel) => onOpenFile(cwd, rel) : undefined}
        />
      );
    }

    if (isMedia || isPdf) {
      if (!modUrl) return <DeletedFilePreview />;
      return isMedia
        ? <MediaPreviewSurface cwd={cwd} filePath={filePath} src={modUrl} />
        : <PdfPreviewSurface cwd={cwd} filePath={filePath} src={modUrl} />;
    }

    if (diffData.is_binary) {
      return (
        <div className="flex flex-col items-center justify-center flex-1 py-12 px-4 text-center text-[#737373] gap-2">
          <FileCode2 className="w-7 h-7 opacity-40" />
          <div className="text-xs font-medium text-[#a3a3a3]">Binary file changed</div>
          <div className="text-[11px]">Text diff is unavailable for this file.</div>
        </div>
      );
    }

    if (diffData.too_large) {
      return (
        <div className="flex flex-col items-center justify-center flex-1 py-12 px-4 text-center text-[#a3a3a3] gap-2">
          <AlertTriangle className="w-6 h-6 text-amber-400" />
          <div className="text-xs font-medium text-[#e5e5e5]">Diff too large to render inline</div>
          <div className="text-[11px] text-[#737373]">
            +{diffData.additions} / -{diffData.deletions} lines changed. Open the file directly or inspect via git CLI.
          </div>
        </div>
      );
    }

    if (
      diffData.original === diffData.modified &&
      !diffData.unified_diff &&
      diffData.additions === 0 &&
      diffData.deletions === 0
    ) {
      return (
        <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
          No changes to display.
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
          ref={monacoDiffRef}
          kind="diff"
          cwd={cwd}
          filePath={filePath}
          originalPath={diffData.original_path}
          original={diffData.original || ''}
          modified={diffData.modified || ''}
          sideBySide={sideBySide}
          wordWrap={wordWrap}
          showWhitespace={showWhitespace}
          collapseUnchanged={collapseUnchanged}
          onHunkStatsChange={(count) => setTotalChanges(count)}
        />
      </Suspense>
    );
  };

  return (
    <div className="flex flex-col h-full w-full min-h-0 bg-[#141414] text-[#e5e5e5]">
      <EditorHeaderBar
        cwd={cwd}
        filePath={filePath}
        wordWrap={wordWrap}
        onToggleWordWrap={() => setWordWrap((v) => !v)}
        showWhitespace={showWhitespace}
        onToggleShowWhitespace={() => setShowWhitespace((v) => !v)}
        leftExtra={
          <div className="flex items-center gap-2 shrink-0">
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-[#a3a3a3]">
              {sourceLabel}
            </span>
            {diffQ.data && !diffQ.isPlaceholderData && (
              <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                {diffQ.data.additions > 0 && (
                  <span className="text-emerald-500">+{diffQ.data.additions}</span>
                )}
                {diffQ.data.deletions > 0 && (
                  <span className="text-red-500">-{diffQ.data.deletions}</span>
                )}
              </span>
            )}
            {diffQ.isPlaceholderData && diffQ.isFetching && (
              <span className="text-[10.5px] text-[#737373]">Loading…</span>
            )}
          </div>
        }
        rightControls={
          <>
            {canToggleVisualPreview && (
              <div className="inline-flex items-center rounded bg-white/[0.05] p-0.5 border border-white/[0.06] mr-1">
                <button
                  type="button"
                  onClick={() => setPreviewMode(true)}
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] cursor-pointer ${
                    previewMode ? 'bg-white/[0.12] text-[#f5f5f5]' : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode(false)}
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] cursor-pointer ${
                    !previewMode ? 'bg-white/[0.12] text-[#f5f5f5]' : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Code className="w-3 h-3" />
                  <span>Diff</span>
                </button>
              </div>
            )}

            {onOpenFile && (
              <button
                type="button"
                onClick={() => onOpenFile(cwd, filePath)}
                title="Open file"
                className="h-6 px-1.5 inline-flex items-center gap-1 rounded text-[11px] text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setCollapseUnchanged((v) => !v)}
              title={collapseUnchanged ? 'Show full file' : 'Collapse unchanged regions'}
              className={`h-6 w-6 inline-flex items-center justify-center rounded transition-colors cursor-pointer ${
                collapseUnchanged
                  ? 'text-[#e5e5e5] bg-white/[0.08]'
                  : 'text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
              }`}
            >
              <ChevronsUpDown className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleToggleSideBySide}
              title={sideBySide ? 'Switch to inline diff' : 'Switch to side-by-side diff'}
              className="h-6 w-6 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              {sideBySide ? <Rows2 className="w-3.5 h-3.5" /> : <Columns2 className="w-3.5 h-3.5" />}
            </button>

            <div className="mx-0.5 h-3.5 w-px bg-white/[0.08]" />

            <button
              type="button"
              onClick={() => jumpChange(-1)}
              disabled={totalChanges === 0 || previewMode}
              title="Previous change (Shift+F7)"
              className="h-6 w-6 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => jumpChange(1)}
              disabled={totalChanges === 0 || previewMode}
              title="Next change (F7)"
              className="h-6 w-6 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
          </>
        }
      />

      {diffQ.isPending ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
          Loading diff…
        </div>
      ) : diffQ.isError && !diffQ.data ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-red-400">
          <span>Failed to load diff: {(diffQ.error as Error)?.message || 'Unknown error'}</span>
          <button
            type="button"
            onClick={() => void diffQ.refetch()}
            className="px-2.5 py-1 rounded bg-white/[0.08] text-[#e5e5e5] hover:bg-white/[0.12] cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : diffQ.data ? (
        renderDiffSurface(diffQ.data)
      ) : null}
    </div>
  );
};
