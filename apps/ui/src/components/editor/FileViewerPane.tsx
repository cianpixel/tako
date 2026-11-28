import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronUp,
  Code,
  Eye,
  FileCode2,
  FolderOpen,
  GitCompareArrows,
  Pencil,
  Save,
  Search,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { EmbeddedDiffBody, getSavedDiffSideBySide } from './DiffViewerPane';
import { EditorHeaderBar } from './EditorHeaderBar';
import { ImagePreviewSurface } from './ImagePreviewSurface';
import { MarkdownPreviewSurface } from './MarkdownPreviewSurface';
import {
  detectLanguage,
  isHtmlFile,
  isImageFile,
  isMarkdownFile,
  renderSyntaxLine,
  type HighlightSpan,
} from './syntax';

const FILE_ROW_HEIGHT = 20;

type FileViewMode = 'source' | 'edit' | 'preview' | 'changes';

export interface FileViewerPaneProps {
  cwd: string;
  filePath: string;
  active: boolean;
  revealLine?: number;
  revealNonce?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onPromotePermanent?: () => void;
}

export const FileViewerPane: React.FC<FileViewerPaneProps> = ({
  cwd,
  filePath,
  active,
  revealLine,
  revealNonce,
  onDirtyChange,
  onPromotePermanent,
}) => {
  const queryClient = useQueryClient();
  const isImage = useMemo(() => isImageFile(filePath), [filePath]);
  const isMarkdown = useMemo(() => isMarkdownFile(filePath), [filePath]);
  const isHtml = useMemo(() => isHtmlFile(filePath), [filePath]);
  const lang = useMemo(() => detectLanguage(filePath), [filePath]);

  const [viewMode, setViewMode] = useState<FileViewMode>('source');
  const [wordWrap, setWordWrap] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);

  // Editing state
  const [draftContent, setDraftContent] = useState<string>('');
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Find-in-file state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatchIdx, setFindMatchIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);

  // Line highlight & scroll
  const [highlightedLine, setHighlightedLine] = useState<number | null>(revealLine ?? null);
  const scrollParentRef = useRef<HTMLDivElement>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);
  const editorGutterRef = useRef<HTMLDivElement>(null);

  const fileQ = useQuery({
    queryKey: ['workspace-file', cwd, filePath],
    queryFn: () => api.workspaceFile(cwd, filePath),
    staleTime: 15_000,
    enabled: Boolean(cwd && filePath && !isImage),
  });

  const changesQ = useQuery({
    queryKey: ['workspace-git-file-diff', cwd, filePath, false, false, false],
    queryFn: () => api.workspaceGitFileDiff(cwd, filePath, { staged: false, untracked: false, committed: false }),
    staleTime: 10_000,
    enabled: Boolean(cwd && filePath && viewMode === 'changes'),
  });

  // Sync draft when file loads and user hasn't edited yet
  useEffect(() => {
    if (fileQ.data && !isDirty) {
      setDraftContent(fileQ.data.content);
    }
  }, [fileQ.data, isDirty]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const content = isDirty ? draftContent : (fileQ.data?.content ?? '');
  const lines = useMemo(() => content.replace(/\r\n/g, '\n').split('\n'), [content]);

  // Find matches across lines
  const findMatches = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [] as { lineIndex: number; start: number; end: number }[];
    const out: { lineIndex: number; start: number; end: number }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      let pos = 0;
      while ((pos = lower.indexOf(q, pos)) !== -1) {
        out.push({ lineIndex: i, start: pos, end: pos + q.length });
        pos += q.length;
        if (out.length >= 2000) return out;
      }
    }
    return out;
  }, [lines, findQuery]);

  const matchesByLine = useMemo(() => {
    const map = new Map<number, HighlightSpan[]>();
    for (let i = 0; i < findMatches.length; i++) {
      const m = findMatches[i];
      const arr = map.get(m.lineIndex) || [];
      arr.push({
        start: m.start,
        end: m.end,
        className:
          i === findMatchIdx
            ? 'bg-amber-400/55 text-black rounded-[2px]'
            : 'bg-amber-400/25 rounded-[2px]',
      });
      map.set(m.lineIndex, arr);
    }
    return map;
  }, [findMatches, findMatchIdx]);

  const virtualizer = useVirtualizer({
    count: viewMode === 'source' ? lines.length : 0,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 24,
  });

  // Scroll to revealLine when opened from Content Search
  useEffect(() => {
    if (!revealLine || revealLine < 1) return;
    setHighlightedLine(revealLine);
    setViewMode('source');
    const raf = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(Math.min(lines.length - 1, Math.max(0, revealLine - 1)), {
        align: 'center',
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [revealLine, revealNonce, lines.length, virtualizer]);

  // Scroll to active find match
  useEffect(() => {
    if (findMatches.length === 0) return;
    const clamped = Math.min(findMatchIdx, findMatches.length - 1);
    const target = findMatches[clamped];
    if (target && viewMode === 'source') {
      virtualizer.scrollToIndex(target.lineIndex, { align: 'center' });
    }
  }, [findMatchIdx, findMatches, viewMode, virtualizer]);

  const handleSave = useCallback(async () => {
    if (!isDirty || isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      await api.workspaceWriteFile(cwd, filePath, draftContent);
      setIsDirty(false);
      await queryClient.invalidateQueries({ queryKey: ['workspace-file', cwd, filePath] });
      await queryClient.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
      await queryClient.invalidateQueries({ queryKey: ['workspace-git-file-diff', cwd, filePath] });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  }, [cwd, filePath, draftContent, isDirty, isSaving, queryClient]);

  // Keyboard shortcuts: Ctrl+S (Save), Ctrl+F (Find), Alt+Z (Word Wrap)
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        if (viewMode === 'edit' || isDirty) {
          e.preventDefault();
          void handleSave();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        if (!isImage) {
          e.preventDefault();
          setFindOpen(true);
          if (viewMode !== 'source') setViewMode('source');
          requestAnimationFrame(() => findInputRef.current?.focus());
        }
      } else if (e.altKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        setWordWrap((v) => !v);
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, viewMode, isDirty, isImage, findOpen, handleSave]);

  const canPreview = isMarkdown || isHtml;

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
            {fileQ.data?.truncated && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                Truncated (512 KB)
              </span>
            )}
          </div>
        }
        rightControls={
          !isImage && !fileQ.data?.is_binary ? (
            <>
              {/* Mode switcher toggle group */}
              <div className="inline-flex items-center rounded bg-white/[0.05] p-0.5 border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  title="Source view"
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                    viewMode === 'source'
                      ? 'bg-white/[0.12] text-[#f5f5f5]'
                      : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Code className="w-3 h-3" />
                  <span>Source</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onPromotePermanent?.();
                    setViewMode('edit');
                  }}
                  title="Edit file"
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                    viewMode === 'edit'
                      ? 'bg-white/[0.12] text-[#f5f5f5]'
                      : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
                {canPreview && (
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    title="Rendered preview"
                    className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                      viewMode === 'preview'
                        ? 'bg-white/[0.12] text-[#f5f5f5]'
                        : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                    }`}
                  >
                    <Eye className="w-3 h-3" />
                    <span>Preview</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewMode((m) => (m === 'changes' ? 'source' : 'changes'))}
                  title="Toggle changes vs HEAD"
                  className={`h-5 px-1.5 inline-flex items-center gap-1 rounded text-[11px] transition-colors cursor-pointer ${
                    viewMode === 'changes'
                      ? 'bg-white/[0.12] text-[#f5f5f5]'
                      : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                  }`}
                >
                  <GitCompareArrows className="w-3 h-3" />
                  <span>Changes</span>
                </button>
              </div>

              {isDirty && (
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={isSaving}
                  title="Save file (Ctrl+S)"
                  className="h-6 px-2 inline-flex items-center gap-1 rounded bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3 h-3" />
                  <span>{isSaving ? 'Saving...' : 'Save'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setFindOpen((v) => !v);
                  if (!findOpen) {
                    if (viewMode !== 'source') setViewMode('source');
                    requestAnimationFrame(() => findInputRef.current?.focus());
                  }
                }}
                title="Find in file (Ctrl+F)"
                className={`h-6 w-6 inline-flex items-center justify-center rounded transition-colors cursor-pointer ${
                  findOpen
                    ? 'bg-white/[0.12] text-[#f5f5f5]'
                    : 'text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            </>
          ) : null
        }
      />

      {saveError && (
        <div className="px-3.5 py-1.5 bg-red-500/15 border-b border-red-500/30 text-[11px] text-red-300 flex items-center justify-between">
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

      {/* Find bar */}
      {findOpen && viewMode === 'source' && (
        <div className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#1e1e1e] border-b border-white/[0.08] text-xs shrink-0">
          <Search className="w-3.5 h-3.5 text-[#737373] shrink-0" />
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindMatchIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && findMatches.length > 0) {
                e.preventDefault();
                setFindMatchIdx((i) =>
                  e.shiftKey
                    ? (i - 1 + findMatches.length) % findMatches.length
                    : (i + 1) % findMatches.length,
                );
              } else if (e.key === 'Escape') {
                setFindOpen(false);
              }
            }}
            placeholder="Find in file..."
            className="flex-1 max-w-xs bg-[#141414] border border-white/[0.1] rounded px-2 py-0.5 text-xs text-[#f0f0f0] outline-none focus:border-white/25"
          />
          <span className="font-mono text-[11px] text-[#737373] tabular-nums min-w-[54px] text-center">
            {findMatches.length > 0 ? `${findMatchIdx + 1} / ${findMatches.length}` : '0 / 0'}
          </span>
          <button
            type="button"
            disabled={findMatches.length === 0}
            onClick={() =>
              setFindMatchIdx((i) => (i - 1 + findMatches.length) % findMatches.length)
            }
            className="h-5 w-5 inline-flex items-center justify-center rounded hover:bg-white/[0.08] disabled:opacity-35 cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={findMatches.length === 0}
            onClick={() => setFindMatchIdx((i) => (i + 1) % findMatches.length)}
            className="h-5 w-5 inline-flex items-center justify-center rounded hover:bg-white/[0.08] disabled:opacity-35 cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setFindOpen(false)}
            className="h-5 w-5 inline-flex items-center justify-center rounded hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body surface */}
      {isImage ? (
        <ImagePreviewSurface src={api.workspaceFileRawUrl(cwd, filePath)} />
      ) : fileQ.isLoading ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
          Loading file...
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
          <div className="text-xs font-medium text-[#d4d4d4]">Binary file — cannot display</div>
          <div className="text-[11px] text-[#737373]">
            {(fileQ.data.size / 1024).toFixed(1)} KB
          </div>
          <button
            type="button"
            onClick={() => void api.workspaceReveal(cwd, filePath).catch(() => {})}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.08] hover:bg-white/[0.12] text-xs text-[#e5e5e5] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Reveal in File Explorer</span>
          </button>
        </div>
      ) : viewMode === 'changes' ? (
        changesQ.isLoading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
            Loading changes...
          </div>
        ) : changesQ.data ? (
          <EmbeddedDiffBody
            cwd={cwd}
            filePath={filePath}
            diffData={changesQ.data}
            sideBySide={getSavedDiffSideBySide()}
            wordWrap={wordWrap}
            showWhitespace={showWhitespace}
            collapseUnchanged={true}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
            No uncommitted changes for this file.
          </div>
        )
      ) : viewMode === 'preview' && isMarkdown ? (
        <MarkdownPreviewSurface content={content} />
      ) : viewMode === 'preview' && isHtml ? (
        <iframe
          title={filePath}
          sandbox="allow-scripts"
          srcDoc={content}
          className="flex-1 w-full border-0 bg-white"
        />
      ) : viewMode === 'edit' ? (
        <div className="flex-1 min-h-0 flex bg-[#141414] font-mono text-[12px] leading-[20px]">
          <div
            ref={editorGutterRef}
            className="w-12 shrink-0 overflow-hidden bg-[#171717] border-r border-white/[0.06] py-2 text-right pr-2.5 text-[11px] text-[#525252] select-none tabular-nums"
          >
            {lines.map((_, idx) => (
              <div key={idx} className="h-[20px] leading-[20px]">
                {idx + 1}
              </div>
            ))}
          </div>
          <textarea
            ref={editorTextareaRef}
            value={draftContent}
            spellCheck={false}
            onScroll={(e) => {
              if (editorGutterRef.current) {
                editorGutterRef.current.scrollTop = e.currentTarget.scrollTop;
              }
            }}
            onChange={(e) => {
              setDraftContent(e.target.value);
              setIsDirty(e.target.value !== (fileQ.data?.content ?? ''));
              onPromotePermanent?.();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                const el = e.currentTarget;
                const start = el.selectionStart;
                const end = el.selectionEnd;
                const next = draftContent.slice(0, start) + '  ' + draftContent.slice(end);
                setDraftContent(next);
                setIsDirty(next !== (fileQ.data?.content ?? ''));
                requestAnimationFrame(() => {
                  el.selectionStart = el.selectionEnd = start + 2;
                });
              }
            }}
            className={`flex-1 min-w-0 h-full resize-none bg-transparent px-3 py-2 text-[#e5e5e5] outline-none ${
              wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre overflow-x-auto'
            }`}
          />
        </div>
      ) : (
        /* Ultra-fast virtualized syntax-highlighted source view */
        <div ref={scrollParentRef} className="flex-1 min-h-0 overflow-auto bg-[#141414]">
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((vItem) => {
              const lineNum = vItem.index + 1;
              const isHighlighted = highlightedLine === lineNum;
              const lineHighlights = matchesByLine.get(vItem.index);
              return (
                <div
                  key={vItem.index}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${vItem.size}px`,
                    transform: `translateY(${vItem.start}px)`,
                  }}
                  className={`flex items-stretch font-mono text-[12px] leading-[20px] ${
                    isHighlighted ? 'bg-amber-500/[0.16]' : 'hover:bg-white/[0.025]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setHighlightedLine(lineNum)}
                    className={`w-12 shrink-0 text-right pr-3 select-none tabular-nums text-[11px] border-r border-white/[0.06] cursor-pointer ${
                      isHighlighted ? 'text-amber-300 bg-amber-500/[0.12]' : 'text-[#525252] hover:text-[#a3a3a3]'
                    }`}
                  >
                    {lineNum}
                  </button>
                  <span
                    className={`flex-1 pl-3 pr-4 text-[#d4d4d4] ${
                      wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                    }`}
                  >
                    {renderSyntaxLine(lines[vItem.index] ?? '', lang, {
                      showWhitespace,
                      highlightRanges: lineHighlights,
                    })}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
