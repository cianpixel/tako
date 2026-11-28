import type { HighlightSpan } from './syntax';

export interface UnifiedDiffRow {
  kind: 'context' | 'add' | 'del' | 'collapsed';
  oldLine?: number;
  newLine?: number;
  text: string;
  /** Group index for F7 / Shift+F7 navigation */
  changeIndex?: number;
  /** For collapsed rows: range of context lines hidden */
  collapseId?: string;
  collapsedCount?: number;
}

export interface SplitDiffRow {
  kind: 'context' | 'change' | 'collapsed';
  left?: { line: number; text: string; type: 'context' | 'del'; highlights?: HighlightSpan[] };
  right?: { line: number; text: string; type: 'context' | 'add'; highlights?: HighlightSpan[] };
  changeIndex?: number;
  collapseId?: string;
  collapsedCount?: number;
}

interface ParsedHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: { type: 'context' | 'add' | 'del'; text: string }[];
}

export interface DiffModel {
  unifiedRows: UnifiedDiffRow[];
  splitRows: SplitDiffRow[];
  changeRowIndicesUnified: number[];
  changeRowIndicesSplit: number[];
  totalChanges: number;
  isLargeFallback: boolean;
}

const MAX_LINES_PER_SIDE = 80_000;
const CONTEXT_AROUND_CHANGE = 3;
const MIN_COLLAPSE_SIZE = 8;

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

function parseUnifiedHunks(unifiedDiff: string): ParsedHunk[] {
  if (!unifiedDiff) return [];
  const rawLines = unifiedDiff.replace(/\r\n/g, '\n').split('\n');
  const hunks: ParsedHunk[] = [];
  let current: ParsedHunk | null = null;

  for (const raw of rawLines) {
    if (raw.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (m) {
        current = {
          oldStart: parseInt(m[1], 10),
          oldCount: m[2] !== undefined ? parseInt(m[2], 10) : 1,
          newStart: parseInt(m[3], 10),
          newCount: m[4] !== undefined ? parseInt(m[4], 10) : 1,
          lines: [],
        };
        hunks.push(current);
      }
      continue;
    }
    if (!current) continue;
    if (raw.startsWith('\\ No newline at end of file')) continue;
    if (raw.startsWith('+')) {
      current.lines.push({ type: 'add', text: raw.slice(1) });
    } else if (raw.startsWith('-')) {
      current.lines.push({ type: 'del', text: raw.slice(1) });
    } else if (raw.startsWith(' ')) {
      current.lines.push({ type: 'context', text: raw.slice(1) });
    }
  }
  return hunks;
}

/**
 * Fast prefix/suffix intra-line diff highlight for paired del/add lines.
 * O(min(lenA, lenB)) — zero allocation spikes.
 */
function computeIntraLineHighlights(
  oldText: string,
  newText: string,
): { left?: HighlightSpan[]; right?: HighlightSpan[] } {
  if (!oldText || !newText || oldText.length > 400 || newText.length > 400) {
    return {};
  }
  let prefix = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefix < minLen && oldText[prefix] === newText[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++;
  }
  const oldEnd = oldText.length - suffix;
  const newEnd = newText.length - suffix;
  // Skip highlighting if almost the entire line changed
  if (prefix === 0 && suffix === 0) return {};
  return {
    left:
      oldEnd > prefix
        ? [{ start: prefix, end: oldEnd, className: 'bg-red-500/35 rounded-[2px]' }]
        : undefined,
    right:
      newEnd > prefix
        ? [{ start: prefix, end: newEnd, className: 'bg-emerald-500/30 rounded-[2px]' }]
        : undefined,
  };
}

/**
 * Builds both Unified and Side-by-Side virtualizable diff rows from git's original + modified + unified_diff.
 * Supports collapsing unchanged regions and expanding individual collapsed blocks by collapseId.
 */
export function buildDiffModel(
  original: string,
  modified: string,
  unifiedDiff: string,
  collapseUnchanged: boolean,
  expandedCollapseIds: ReadonlySet<string>,
): DiffModel {
  const origLines = splitLines(original);
  const modLines = splitLines(modified);

  if (origLines.length > MAX_LINES_PER_SIDE || modLines.length > MAX_LINES_PER_SIDE) {
    return {
      unifiedRows: [],
      splitRows: [],
      changeRowIndicesUnified: [],
      changeRowIndicesSplit: [],
      totalChanges: 0,
      isLargeFallback: true,
    };
  }

  const hunks = parseUnifiedHunks(unifiedDiff);

  // Build full raw stream of aligned lines (context / add / del)
  type RawEntry =
    | { kind: 'context'; oldLine: number; newLine: number; text: string }
    | { kind: 'del'; oldLine: number; text: string }
    | { kind: 'add'; newLine: number; text: string };

  const entries: RawEntry[] = [];

  if (hunks.length === 0) {
    // Either identical or completely new/deleted without hunks
    if (origLines.length === 0 && modLines.length > 0) {
      for (let i = 0; i < modLines.length; i++) {
        entries.push({ kind: 'add', newLine: i + 1, text: modLines[i] });
      }
    } else if (modLines.length === 0 && origLines.length > 0) {
      for (let i = 0; i < origLines.length; i++) {
        entries.push({ kind: 'del', oldLine: i + 1, text: origLines[i] });
      }
    } else {
      for (let i = 0; i < modLines.length; i++) {
        entries.push({ kind: 'context', oldLine: i + 1, newLine: i + 1, text: modLines[i] });
      }
    }
  } else {
    let oldPos = 1;
    let newPos = 1;

    for (const hunk of hunks) {
      // Fill unchanged lines before this hunk from origLines / modLines
      const gapEndOld = Math.max(oldPos, hunk.oldStart);
      while (oldPos < gapEndOld && oldPos <= origLines.length) {
        entries.push({
          kind: 'context',
          oldLine: oldPos,
          newLine: newPos,
          text: origLines[oldPos - 1] ?? '',
        });
        oldPos++;
        newPos++;
      }

      for (const hl of hunk.lines) {
        if (hl.type === 'context') {
          entries.push({ kind: 'context', oldLine: oldPos, newLine: newPos, text: hl.text });
          oldPos++;
          newPos++;
        } else if (hl.type === 'del') {
          entries.push({ kind: 'del', oldLine: oldPos, text: hl.text });
          oldPos++;
        } else {
          entries.push({ kind: 'add', newLine: newPos, text: hl.text });
          newPos++;
        }
      }
    }

    // Trailing unchanged lines after last hunk
    while (oldPos <= origLines.length && newPos <= modLines.length) {
      entries.push({
        kind: 'context',
        oldLine: oldPos,
        newLine: newPos,
        text: origLines[oldPos - 1] ?? '',
      });
      oldPos++;
      newPos++;
    }
  }

  // Group consecutive entries into runs of context vs change blocks
  type Block =
    | { type: 'context'; items: Extract<RawEntry, { kind: 'context' }>[] }
    | { type: 'change'; items: Exclude<RawEntry, { kind: 'context' }>[] };

  const blocks: Block[] = [];
  for (const e of entries) {
    if (e.kind === 'context') {
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'context') {
        last.items.push(e);
      } else {
        blocks.push({ type: 'context', items: [e] });
      }
    } else {
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'change') {
        last.items.push(e);
      } else {
        blocks.push({ type: 'change', items: [e] });
      }
    }
  }

  const unifiedRows: UnifiedDiffRow[] = [];
  const splitRows: SplitDiffRow[] = [];
  const changeRowIndicesUnified: number[] = [];
  const changeRowIndicesSplit: number[] = [];
  let changeIdx = 0;

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx];
    if (block.type === 'context') {
      const items = block.items;
      const isFirst = bIdx === 0;
      const isLast = bIdx === blocks.length - 1;
      const collapseId = `c:${bIdx}:${items[0]?.oldLine ?? 0}`;
      const canCollapse =
        collapseUnchanged &&
        !expandedCollapseIds.has(collapseId) &&
        blocks.length > 1 &&
        items.length >= MIN_COLLAPSE_SIZE + (isFirst ? 0 : CONTEXT_AROUND_CHANGE) + (isLast ? 0 : CONTEXT_AROUND_CHANGE);

      if (canCollapse) {
        const headCount = isFirst ? 0 : CONTEXT_AROUND_CHANGE;
        const tailCount = isLast ? 0 : CONTEXT_AROUND_CHANGE;
        const hiddenCount = items.length - headCount - tailCount;

        for (let i = 0; i < headCount; i++) {
          const it = items[i];
          unifiedRows.push({ kind: 'context', oldLine: it.oldLine, newLine: it.newLine, text: it.text });
          splitRows.push({
            kind: 'context',
            left: { line: it.oldLine, text: it.text, type: 'context' },
            right: { line: it.newLine, text: it.text, type: 'context' },
          });
        }

        unifiedRows.push({
          kind: 'collapsed',
          text: `${hiddenCount} unchanged lines`,
          collapseId,
          collapsedCount: hiddenCount,
        });
        splitRows.push({
          kind: 'collapsed',
          collapseId,
          collapsedCount: hiddenCount,
        });

        for (let i = items.length - tailCount; i < items.length; i++) {
          const it = items[i];
          unifiedRows.push({ kind: 'context', oldLine: it.oldLine, newLine: it.newLine, text: it.text });
          splitRows.push({
            kind: 'context',
            left: { line: it.oldLine, text: it.text, type: 'context' },
            right: { line: it.newLine, text: it.text, type: 'context' },
          });
        }
      } else {
        for (const it of items) {
          unifiedRows.push({ kind: 'context', oldLine: it.oldLine, newLine: it.newLine, text: it.text });
          splitRows.push({
            kind: 'context',
            left: { line: it.oldLine, text: it.text, type: 'context' },
            right: { line: it.newLine, text: it.text, type: 'context' },
          });
        }
      }
    } else {
      // Change block
      const curChange = changeIdx++;
      changeRowIndicesUnified.push(unifiedRows.length);
      changeRowIndicesSplit.push(splitRows.length);

      const dels: Extract<RawEntry, { kind: 'del' }>[] = [];
      const adds: Extract<RawEntry, { kind: 'add' }>[] = [];
      for (const it of block.items) {
        if (it.kind === 'del') {
          dels.push(it);
          unifiedRows.push({ kind: 'del', oldLine: it.oldLine, text: it.text, changeIndex: curChange });
        } else {
          adds.push(it);
          unifiedRows.push({ kind: 'add', newLine: it.newLine, text: it.text, changeIndex: curChange });
        }
      }

      const maxPairs = Math.max(dels.length, adds.length);
      for (let i = 0; i < maxPairs; i++) {
        const d = dels[i];
        const a = adds[i];
        const intra = d && a ? computeIntraLineHighlights(d.text, a.text) : {};
        splitRows.push({
          kind: 'change',
          changeIndex: curChange,
          left: d ? { line: d.oldLine, text: d.text, type: 'del', highlights: intra.left } : undefined,
          right: a ? { line: a.newLine, text: a.text, type: 'add', highlights: intra.right } : undefined,
        });
      }
    }
  }

  return {
    unifiedRows,
    splitRows,
    changeRowIndicesUnified,
    changeRowIndicesSplit,
    totalChanges: changeIdx,
    isLargeFallback: false,
  };
}
