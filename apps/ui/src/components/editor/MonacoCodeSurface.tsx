import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type * as MonacoNS from 'monaco-editor';
import { ensureMonacoSetup, resolveMonacoLanguage, TAKO_MONACO_THEME } from './monacoSetup';

const MONACO_FONT_FAMILY =
  "ui-monospace, 'Cascadia Code', 'JetBrains Mono', SFMono-Regular, Menlo, Monaco, Consolas, monospace";

const MAX_CACHED_MODELS = 36;

interface CachedCodeEntry {
  model: MonacoNS.editor.ITextModel;
  viewState: MonacoNS.editor.ICodeEditorViewState | null;
}

const codeModelCache = new Map<string, CachedCodeEntry>();

function buildModelCacheKey(cwd: string, filePath: string): string {
  return `${cwd.replace(/\\/g, '/')}::${filePath.replace(/\\/g, '/')}`;
}

function getOrCreateCachedCodeEntry(
  monaco: typeof MonacoNS,
  cwd: string,
  filePath: string,
  initialValue: string,
  language: string,
): CachedCodeEntry {
  const key = buildModelCacheKey(cwd, filePath);
  const existing = codeModelCache.get(key);
  if (existing && !existing.model.isDisposed()) {
    // Refresh LRU order
    codeModelCache.delete(key);
    codeModelCache.set(key, existing);
    if (existing.model.getLanguageId() !== language) {
      monaco.editor.setModelLanguage(existing.model, language);
    }
    return existing;
  }

  const safePath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const encodedScope = encodeURIComponent(cwd.replace(/\\/g, '/'));
  const uri = monaco.Uri.parse(`inmemory://tako-workspace/${encodedScope}/${safePath}`);
  let model = monaco.editor.getModel(uri);
  if (!model || model.isDisposed()) {
    model = monaco.editor.createModel(initialValue, language, uri);
  } else {
    if (model.getValue() !== initialValue) {
      model.setValue(initialValue);
    }
    if (model.getLanguageId() !== language) {
      monaco.editor.setModelLanguage(model, language);
    }
  }

  const entry: CachedCodeEntry = { model, viewState: null };
  codeModelCache.set(key, entry);

  while (codeModelCache.size > MAX_CACHED_MODELS) {
    const oldestKey = codeModelCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = codeModelCache.get(oldestKey);
    codeModelCache.delete(oldestKey);
    if (oldest && !oldest.model.isDisposed()) {
      oldest.model.dispose();
    }
  }
  return entry;
}

export interface MonacoDiffHandle {
  goToNextChange: () => void;
  goToPrevChange: () => void;
}

export type MonacoSurfaceProps =
  | {
      kind: 'code';
      cwd: string;
      filePath: string;
      value: string;
      onChange?: (next: string) => void;
      onSave?: () => void;
      readOnly?: boolean;
      wordWrap?: boolean;
      showWhitespace?: boolean;
      revealLine?: number;
      revealColumn?: number;
      revealNonce?: number;
    }
  | {
      kind: 'diff';
      cwd: string;
      filePath: string;
      originalPath?: string;
      original: string;
      modified: string;
      sideBySide: boolean;
      wordWrap: boolean;
      showWhitespace: boolean;
      collapseUnchanged: boolean;
      onHunkStatsChange?: (count: number, currentIndex: number) => void;
    };

let diffModelCounter = 0;

const MonacoCodeSurface = React.forwardRef<MonacoDiffHandle, MonacoSurfaceProps>(function MonacoCodeSurface(
  props,
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const codeEditorRef = useRef<MonacoNS.editor.IStandaloneCodeEditor | null>(null);
  const diffEditorRef = useRef<MonacoNS.editor.IStandaloneDiffEditor | null>(null);
  const diffRevealFrameRef = useRef<number | null>(null);
  const diffNeedsRevealRef = useRef(true);
  const suppressChangeRef = useRef(false);
  const activeCodeKeyRef = useRef<string>('');
  const revealDecorationsRef = useRef<MonacoNS.editor.IEditorDecorationsCollection | null>(null);
  const revealTimerRef = useRef<number | null>(null);

  const callbacksRef = useRef({
    onChange: props.kind === 'code' ? props.onChange : undefined,
    onSave: props.kind === 'code' ? props.onSave : undefined,
    onHunkStatsChange: props.kind === 'diff' ? props.onHunkStatsChange : undefined,
  });

  useLayoutEffect(() => {
    callbacksRef.current = {
      onChange: props.kind === 'code' ? props.onChange : undefined,
      onSave: props.kind === 'code' ? props.onSave : undefined,
      onHunkStatsChange: props.kind === 'diff' ? props.onHunkStatsChange : undefined,
    };
  });

  const computeCurrentDiffIndex = (diffEditor: MonacoNS.editor.IStandaloneDiffEditor): { count: number; idx: number } => {
    const changes = diffEditor.getLineChanges() ?? [];
    if (changes.length === 0) return { count: 0, idx: 0 };
    const modPos = diffEditor.getModifiedEditor().getPosition();
    const curLine = modPos?.lineNumber ?? 1;
    let bestIdx = 0;
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      const start = c.modifiedStartLineNumber || c.originalStartLineNumber || 1;
      if (curLine >= start) {
        bestIdx = i;
      } else {
        break;
      }
    }
    return { count: changes.length, idx: bestIdx };
  };

  useImperativeHandle(ref, () => ({
    goToNextChange: () => {
      const de = diffEditorRef.current;
      if (!de) return;
      de.goToDiff('next');
      const { count, idx } = computeCurrentDiffIndex(de);
      callbacksRef.current.onHunkStatsChange?.(count, idx);
    },
    goToPrevChange: () => {
      const de = diffEditorRef.current;
      if (!de) return;
      de.goToDiff('previous');
      const { count, idx } = computeCurrentDiffIndex(de);
      callbacksRef.current.onHunkStatsChange?.(count, idx);
    },
  }));

  // ── Standalone Code Editor lifecycle ──
  useEffect(() => {
    if (props.kind !== 'code') return;
    const host = containerRef.current;
    if (!host) return;
    const monaco = ensureMonacoSetup();

    const editor = monaco.editor.create(host, {
      theme: TAKO_MONACO_THEME,
      automaticLayout: true,
      fontFamily: MONACO_FONT_FAMILY,
      fontSize: 12.5,
      lineHeight: 20,
      tabSize: 2,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      renderLineHighlight: 'all',
      padding: { top: 10, bottom: 16 },
      folding: true,
      bracketPairColorization: { enabled: true },
      guides: { indentation: true, bracketPairs: false },
      wordWrap: props.wordWrap ? 'on' : 'off',
      renderWhitespace: props.showWhitespace ? 'all' : 'selection',
      readOnly: Boolean(props.readOnly),
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
      stickyScroll: { enabled: false },
    });

    codeEditorRef.current = editor;
    revealDecorationsRef.current = editor.createDecorationsCollection();

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      callbacksRef.current.onSave?.();
    });

    const changeSub = editor.onDidChangeModelContent(() => {
      if (suppressChangeRef.current) return;
      const m = editor.getModel();
      if (!m) return;
      callbacksRef.current.onChange?.(m.getValue());
    });

    return () => {
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      if (activeCodeKeyRef.current) {
        const prev = codeModelCache.get(activeCodeKeyRef.current);
        if (prev) {
          prev.viewState = editor.saveViewState();
        }
      }
      changeSub.dispose();
      // Detach cached model before disposing editor so model & undo stack stay alive
      editor.setModel(null);
      editor.dispose();
      codeEditorRef.current = null;
      revealDecorationsRef.current = null;
    };
    // Only recreate editor if `kind` switches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kind]);

  // Swap/sync model when `cwd` or `filePath` changes in code mode
  const codeCwd = props.kind === 'code' ? props.cwd : '';
  const codeFilePath = props.kind === 'code' ? props.filePath : '';
  const codeValue = props.kind === 'code' ? props.value : '';
  const codeReadOnly = props.kind === 'code' ? Boolean(props.readOnly) : true;
  const codeWordWrap = props.kind === 'code' ? Boolean(props.wordWrap) : false;
  const codeShowWhitespace = props.kind === 'code' ? Boolean(props.showWhitespace) : false;
  const codeRevealLine = props.kind === 'code' ? props.revealLine : undefined;
  const codeRevealColumn = props.kind === 'code' ? props.revealColumn : undefined;
  const codeRevealNonce = props.kind === 'code' ? props.revealNonce : undefined;

  useEffect(() => {
    if (props.kind !== 'code') return;
    const editor = codeEditorRef.current;
    if (!editor) return;
    const monaco = ensureMonacoSetup();

    const nextKey = buildModelCacheKey(codeCwd, codeFilePath);
    if (activeCodeKeyRef.current && activeCodeKeyRef.current !== nextKey) {
      const prevEntry = codeModelCache.get(activeCodeKeyRef.current);
      if (prevEntry) {
        prevEntry.viewState = editor.saveViewState();
      }
    }

    const lang = resolveMonacoLanguage(codeFilePath);
    const entry = getOrCreateCachedCodeEntry(monaco, codeCwd, codeFilePath, codeValue, lang);
    activeCodeKeyRef.current = nextKey;

    if (editor.getModel() !== entry.model) {
      suppressChangeRef.current = true;
      try {
        if (entry.model.getValue() !== codeValue) {
          entry.model.setValue(codeValue);
        }
        editor.setModel(entry.model);
        if (entry.viewState) {
          editor.restoreViewState(entry.viewState);
        }
      } finally {
        suppressChangeRef.current = false;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kind, codeCwd, codeFilePath]);

  // Reconcile external `value` updates (e.g. Revert / Reload from disk) without wiping cursor when typing
  useEffect(() => {
    if (props.kind !== 'code') return;
    const editor = codeEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (model.getValue() === codeValue) return;

    suppressChangeRef.current = true;
    try {
      const fullRange = model.getFullModelRange();
      editor.pushUndoStop();
      model.pushEditOperations([], [{ range: fullRange, text: codeValue }], () => null);
      editor.pushUndoStop();
    } finally {
      suppressChangeRef.current = false;
    }
  }, [props.kind, codeValue]);

  // Update code editor options dynamically
  useEffect(() => {
    if (props.kind !== 'code') return;
    codeEditorRef.current?.updateOptions({
      readOnly: codeReadOnly,
      wordWrap: codeWordWrap ? 'on' : 'off',
      renderWhitespace: codeShowWhitespace ? 'all' : 'selection',
    });
  }, [props.kind, codeReadOnly, codeWordWrap, codeShowWhitespace]);

  // Reveal line & transient highlight in code mode
  useEffect(() => {
    if (props.kind !== 'code') return;
    if (!codeRevealLine || codeRevealLine <= 0) return;
    const editor = codeEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;

    const clampedLine = Math.min(Math.max(1, codeRevealLine), Math.max(1, model.getLineCount()));
    editor.revealLineInCenter(clampedLine);
    editor.setPosition({ lineNumber: clampedLine, column: Math.min(Math.max(1, codeRevealColumn || 1), model.getLineMaxColumn(clampedLine)) });
    revealDecorationsRef.current?.set([
      {
        range: {
          startLineNumber: clampedLine,
          startColumn: 1,
          endLineNumber: clampedLine,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: 'tako-monaco-reveal-line',
        },
      },
    ]);
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
    }
    revealTimerRef.current = window.setTimeout(() => {
      revealDecorationsRef.current?.clear();
      revealTimerRef.current = null;
    }, 1800);
  }, [props.kind, codeFilePath, codeRevealLine, codeRevealColumn, codeRevealNonce]);

  // ── Diff Editor lifecycle ──
  const diffFilePath = props.kind === 'diff' ? props.filePath : '';
  const diffOriginalPath = props.kind === 'diff' ? props.originalPath : undefined;
  const diffOriginal = props.kind === 'diff' ? props.original : '';
  const diffModified = props.kind === 'diff' ? props.modified : '';
  const diffSideBySide = props.kind === 'diff' ? props.sideBySide : false;
  const diffWordWrap = props.kind === 'diff' ? props.wordWrap : false;
  const diffShowWhitespace = props.kind === 'diff' ? props.showWhitespace : false;
  const diffCollapseUnchanged = props.kind === 'diff' ? props.collapseUnchanged : false;

  useEffect(() => {
    if (props.kind !== 'diff') return;
    const host = containerRef.current;
    if (!host) return;
    const monaco = ensureMonacoSetup();

    const diffEditor = monaco.editor.createDiffEditor(host, {
      theme: TAKO_MONACO_THEME,
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: diffSideBySide,
      useInlineViewWhenSpaceIsLimited: false,
      ignoreTrimWhitespace: false,
      renderIndicators: true,
      renderMarginRevertIcon: false,
      fontFamily: MONACO_FONT_FAMILY,
      fontSize: 12.5,
      lineHeight: 20,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      padding: { top: 8, bottom: 16 },
      wordWrap: diffWordWrap ? 'on' : 'off',
      renderWhitespace: diffShowWhitespace ? 'all' : 'none',
      hideUnchangedRegions: {
        enabled: diffCollapseUnchanged,
        contextLineCount: 3,
        minimumLineCount: 4,
        revealLineCount: 20,
      },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
      stickyScroll: { enabled: false },
    });

    diffEditorRef.current = diffEditor;

    const id = ++diffModelCounter;
    const origLang = resolveMonacoLanguage(diffOriginalPath || diffFilePath);
    const modLang = resolveMonacoLanguage(diffFilePath);
    const origModel = monaco.editor.createModel(
      diffOriginal,
      origLang,
      monaco.Uri.parse(`inmemory://tako-diff-orig/${id}/${(diffOriginalPath || diffFilePath).replace(/^\/+/, '')}`),
    );
    const modModel = monaco.editor.createModel(
      diffModified,
      modLang,
      monaco.Uri.parse(`inmemory://tako-diff-mod/${id}/${diffFilePath.replace(/^\/+/, '')}`),
    );
    diffEditor.setModel({ original: origModel, modified: modModel });

    // Computing the diff and laying out its hidden regions/view zones are
    // separate tasks. Keep the whole surface transparent until geometry settles.
    host.style.opacity = '0';
    diffNeedsRevealRef.current = true;
    let computedVersions: [number, number] | undefined;
    const versionsMatch = () => computedVersions && !origModel.isDisposed() && !modModel.isDisposed() &&
      origModel.getVersionId() === computedVersions[0] && modModel.getVersionId() === computedVersions[1];
    const scheduleReveal = () => {
      if (!versionsMatch() || host.style.opacity === '1') return;
      if (diffRevealFrameRef.current !== null) cancelAnimationFrame(diffRevealFrameRef.current);
      let lastGeometry = '';
      let stableFrames = 0;
      const settle = () => {
        diffRevealFrameRef.current = null;
        if (!versionsMatch()) return;
        // Inactive tabs have no usable viewport. ResizeObserver resumes this
        // when the tab actually becomes visible instead of revealing a 0px layout.
        if (!host.clientWidth || !host.clientHeight) return;
        diffEditor.layout({ width: host.clientWidth, height: host.clientHeight });
        const editors = [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor()];
        editors.forEach(editor => editor.render(true));
        const geometry = JSON.stringify(editors.map(editor => [
          editor.getLayoutInfo().width, editor.getLayoutInfo().height,
          editor.getContentHeight(), editor.getScrollTop(), editor.getScrollLeft(),
        ]));
        stableFrames = geometry === lastGeometry ? stableFrames + 1 : 0;
        lastGeometry = geometry;
        if (stableFrames >= 2) host.style.opacity = '1';
        else diffRevealFrameRef.current = requestAnimationFrame(settle);
      };
      diffRevealFrameRef.current = requestAnimationFrame(settle);
    };
    const updateSub = diffEditor.onDidUpdateDiff(() => {
      const { count, idx } = computeCurrentDiffIndex(diffEditor);
      callbacksRef.current.onHunkStatsChange?.(count, idx);
      if (diffNeedsRevealRef.current && count > 0) {
        diffNeedsRevealRef.current = false;
        const change = diffEditor.getLineChanges()?.[0];
        if (change) diffEditor.getModifiedEditor().revealLineInCenter(
          Math.max(1, change.modifiedStartLineNumber), monaco.editor.ScrollType.Immediate,
        );
      }
      computedVersions = [origModel.getVersionId(), modModel.getVersionId()];
      scheduleReveal();
    });
    const resizeObserver = new ResizeObserver(scheduleReveal);
    resizeObserver.observe(host);

    const cursorSub = diffEditor.getModifiedEditor().onDidChangeCursorPosition(() => {
      const { count, idx } = computeCurrentDiffIndex(diffEditor);
      callbacksRef.current.onHunkStatsChange?.(count, idx);
    });

    return () => {
      if (diffRevealFrameRef.current !== null) cancelAnimationFrame(diffRevealFrameRef.current);
      diffRevealFrameRef.current = null;
      resizeObserver.disconnect();
      updateSub.dispose();
      cursorSub.dispose();
      diffEditor.setModel(null);
      origModel.dispose();
      modModel.dispose();
      diffEditor.dispose();
      diffEditorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kind]);

  // Sync diff models when file or diff text updates
  useLayoutEffect(() => {
    if (props.kind !== 'diff') return;
    const de = diffEditorRef.current;
    const model = de?.getModel();
    if (!de || !model) return;
    const monaco = ensureMonacoSetup();
    const changed = model.original.getValue() !== diffOriginal || model.modified.getValue() !== diffModified;
    if (changed) {
      if (containerRef.current) containerRef.current.style.opacity = '0';
      if (diffRevealFrameRef.current !== null) cancelAnimationFrame(diffRevealFrameRef.current);
      diffRevealFrameRef.current = null;
      diffNeedsRevealRef.current = true;
    }

    const origLang = resolveMonacoLanguage(diffOriginalPath || diffFilePath);
    const modLang = resolveMonacoLanguage(diffFilePath);
    if (model.original.getLanguageId() !== origLang) {
      monaco.editor.setModelLanguage(model.original, origLang);
    }
    if (model.modified.getLanguageId() !== modLang) {
      monaco.editor.setModelLanguage(model.modified, modLang);
    }
    if (model.original.getValue() !== diffOriginal) {
      model.original.setValue(diffOriginal);
    }
    if (model.modified.getValue() !== diffModified) {
      model.modified.setValue(diffModified);
    }
  }, [props.kind, diffFilePath, diffOriginalPath, diffOriginal, diffModified]);

  // Sync diff view options dynamically
  useEffect(() => {
    if (props.kind !== 'diff') return;
    const de = diffEditorRef.current;
    if (!de) return;
    de.updateOptions({
      renderSideBySide: diffSideBySide,
      wordWrap: diffWordWrap ? 'on' : 'off',
      renderWhitespace: diffShowWhitespace ? 'all' : 'none',
      hideUnchangedRegions: {
        enabled: diffCollapseUnchanged,
        contextLineCount: 3,
        minimumLineCount: 4,
        revealLineCount: 20,
      },
    });
    de.getOriginalEditor().updateOptions({
      wordWrap: diffWordWrap ? 'on' : 'off',
      renderWhitespace: diffShowWhitespace ? 'all' : 'none',
    });
    de.getModifiedEditor().updateOptions({
      wordWrap: diffWordWrap ? 'on' : 'off',
      renderWhitespace: diffShowWhitespace ? 'all' : 'none',
    });
  }, [props.kind, diffSideBySide, diffWordWrap, diffShowWhitespace, diffCollapseUnchanged]);

  return (
    <div className="relative flex-1 min-h-0 w-full bg-[#141414]">
      <style>{`
        .tako-monaco-reveal-line {
          background-color: rgba(245, 158, 11, 0.16) !important;
          box-shadow: inset 2px 0 0 #f59e0b;
        }
      `}</style>
      <div ref={containerRef} data-tako-diff-surface={props.kind === 'diff' || undefined} className="h-full w-full" style={{ opacity: props.kind === 'diff' ? 0 : 1 }} />
    </div>
  );
});

export default MonacoCodeSurface;
