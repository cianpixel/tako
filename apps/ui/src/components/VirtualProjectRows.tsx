import React from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';

export interface VirtualProjectRow {
  key: string;
  kind: 'header' | 'project';
}

/** Window project rows against the existing sidebar scroll container. */
export function VirtualProjectRows<T extends VirtualProjectRow>({
  rows, viewportRef, retainedKeys, renderRow, disabled = false,
}: {
  rows: readonly T[];
  viewportRef: React.RefObject<HTMLDivElement | null>;
  retainedKeys: ReadonlySet<string>;
  renderRow: (row: T) => React.ReactNode;
  disabled?: boolean;
}) {
  const indices = React.useMemo(() => {
    const result: number[] = [];
    rows.forEach((row, index) => { if (retainedKeys.has(row.key)) result.push(index); });
    return result;
  }, [rows, retainedKeys]);
  const virtual = useVirtualizer({
    count: rows.length,
    enabled: !disabled,
    getScrollElement: () => viewportRef.current,
    estimateSize: index => rows[index].kind === 'header' ? 24 : 40,
    getItemKey: index => rows[index].key,
    overscan: 6,
    rangeExtractor: React.useCallback(range => Array.from(new Set([...defaultRangeExtractor(range), ...indices])).sort((a, b) => a - b), [indices]),
  });
  const items = disabled
    ? rows.map((row, index) => ({ key: row.key, index, start: 0 }))
    : virtual.getVirtualItems();
  return <div data-virtual-project-rows={!disabled || undefined} data-project-search-rows={disabled || undefined} style={disabled ? undefined : {height: virtual.getTotalSize(), position:'relative', overflowAnchor:'none'}}>
    {items.map(item => <div key={item.key} data-index={item.index} ref={disabled ? undefined : virtual.measureElement} style={disabled ? undefined : {position:'absolute', top:0, left:0, width:'100%', transform:`translateY(${item.start}px)`}}>{renderRow(rows[item.index])}</div>)}
  </div>;
}
