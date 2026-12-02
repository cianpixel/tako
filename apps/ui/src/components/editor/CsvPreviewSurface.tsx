import React, { useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';

function detectDelimiter(sample: string, filePath: string): string {
  if (filePath.toLowerCase().endsWith('.tsv')) return '\t';
  const firstLine = sample.split(/\r?\n/)[0] || '';
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  const tabs = (firstLine.match(/\t/g) || []).length;
  if (tabs > commas && tabs > semis) return '\t';
  if (semis > commas) return ';';
  return ',';
}

function parseDelimitedText(content: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const n = content.length;

  for (let i = 0; i < n; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (i + 1 < n && content[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop trailing completely empty line
  while (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
  }
  return rows;
}

export interface CsvPreviewSurfaceProps {
  content: string;
  filePath: string;
}

export const CsvPreviewSurface: React.FC<CsvPreviewSurfaceProps> = ({ content, filePath }) => {
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const { headers, dataRows, colCount } = useMemo(() => {
    const delim = detectDelimiter(content.slice(0, 4096), filePath);
    const parsed = parseDelimitedText(content, delim);
    if (parsed.length === 0) {
      return { headers: [] as string[], dataRows: [] as string[][], colCount: 0 };
    }
    let maxCols = 0;
    for (const r of parsed) {
      if (r.length > maxCols) maxCols = r.length;
    }
    const hdr = Array.from({ length: maxCols }, (_, idx) => parsed[0][idx] || `Column ${idx + 1}`);
    const body = parsed.slice(1);
    return { headers: hdr, dataRows: body, colCount: maxCols };
  }, [content, filePath]);

  const filteredAndSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = dataRows;
    if (q) {
      list = list.filter((row) => row.some((cell) => cell.toLowerCase().includes(q)));
    }
    if (sortCol !== null && sortCol >= 0 && sortCol < colCount) {
      const col = sortCol;
      const dir = sortAsc ? 1 : -1;
      list = [...list].sort((a, b) => {
        const av = (a[col] ?? '').trim();
        const bv = (b[col] ?? '').trim();
        const an = Number(av);
        const bn = Number(bv);
        if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
          return (an - bn) * dir;
        }
        return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * dir;
      });
    }
    return list;
  }, [colCount, dataRows, query, sortAsc, sortCol]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: filteredAndSorted.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 28,
    overscan: 20,
  });

  const toggleSort = (colIdx: number) => {
    if (sortCol === colIdx) {
      if (sortAsc) {
        setSortAsc(false);
      } else {
        setSortCol(null);
        setSortAsc(true);
      }
    } else {
      setSortCol(colIdx);
      setSortAsc(true);
    }
  };

  const gridTemplateColumns = useMemo(
    () => `56px repeat(${Math.max(1, colCount)}, minmax(140px, 1fr))`,
    [colCount],
  );

  if (colCount === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#141414] text-xs text-[#737373]">
        Empty table
      </div>
    );
  }

  const virtualItems = rowVirtualizer.getVirtualItems();

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      {/* Table toolbar */}
      <div className="flex items-center justify-between gap-3 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3] shrink-0">
        <div className="font-mono text-[11px] text-[#8a8a8a]">
          {filteredAndSorted.length.toLocaleString()}
          {filteredAndSorted.length !== dataRows.length ? ` / ${dataRows.length.toLocaleString()}` : ''} rows ·{' '}
          {colCount} cols
        </div>

        <div className="relative flex items-center w-56 max-w-full">
          <Search className="w-3.5 h-3.5 text-[#666] absolute left-2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter rows…"
            className="w-full h-6 pl-7 pr-6 rounded border border-white/[0.08] bg-[#121212] text-[11px] text-[#e5e5e5] placeholder-[#666] focus:outline-none focus:border-white/[0.2]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 text-[#737373] hover:text-[#d4d4d8] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable virtualized grid */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto">
        <div style={{ minWidth: `${56 + colCount * 140}px` }}>
          {/* Sticky Header */}
          <div
            style={{ display: 'grid', gridTemplateColumns }}
            className="sticky top-0 z-10 bg-[#1c1c1e] border-b border-white/[0.1] text-[11px] font-semibold text-[#e4e4e7] select-none"
          >
            <div className="px-2.5 py-1.5 text-right font-mono text-[10px] text-[#666] border-r border-white/[0.06]">
              #
            </div>
            {headers.map((h, ci) => {
              const sorted = sortCol === ci;
              return (
                <button
                  key={ci}
                  type="button"
                  onClick={() => toggleSort(ci)}
                  title={h}
                  className="px-2.5 py-1.5 text-left flex items-center justify-between gap-1.5 border-r border-white/[0.06] hover:bg-white/[0.05] truncate cursor-pointer"
                >
                  <span className="truncate">{h}</span>
                  {sorted &&
                    (sortAsc ? (
                      <ArrowUp className="w-3 h-3 text-sky-400 shrink-0" />
                    ) : (
                      <ArrowDown className="w-3 h-3 text-sky-400 shrink-0" />
                    ))}
                </button>
              );
            })}
          </div>

          {/* Virtualized Rows */}
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: 'relative',
            }}
          >
            {virtualItems.map((vi) => {
              const row = filteredAndSorted[vi.index];
              return (
                <div
                  key={vi.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: `${vi.size}px`,
                    transform: `translateY(${vi.start}px)`,
                    display: 'grid',
                    gridTemplateColumns,
                  }}
                  className={`border-b border-white/[0.04] text-[11.5px] text-[#d4d4d8] hover:bg-white/[0.04] ${
                    vi.index % 2 === 1 ? 'bg-white/[0.015]' : ''
                  }`}
                >
                  <div className="px-2.5 flex items-center justify-end font-mono text-[10px] text-[#5c5c5c] border-r border-white/[0.05] select-none">
                    {vi.index + 1}
                  </div>
                  {Array.from({ length: colCount }, (_, ci) => {
                    const val = row[ci] ?? '';
                    return (
                      <div
                        key={ci}
                        title={val}
                        className="px-2.5 flex items-center truncate border-r border-white/[0.05] font-mono text-[11px]"
                      >
                        {val}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
