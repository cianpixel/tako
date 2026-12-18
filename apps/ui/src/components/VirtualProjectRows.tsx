import React from 'react';
import { defaultRangeExtractor, measureElement, observeElementRect, observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';

const measuredRowHeights = new WeakMap<Element, number>();
const measureVisibleRow: typeof measureElement = (element, entry, instance) => {
  if (!element.getClientRects().length) return measuredRowHeights.get(element) ?? 40;
  const height = measureElement(element, entry, instance);
  if (height > 0) measuredRowHeights.set(element, height);
  return height;
};

const observeVisibleRect: typeof observeElementRect = (instance, callback) =>
  observeElementRect(instance, rect => {
    // display:none is a parked sidebar, not an empty viewport. Preserve its
    // measured range so hiding it cannot unmount loaded project groups.
    if (rect.width > 0 && rect.height > 0) callback(rect);
  });
const observeVisibleOffset: typeof observeElementOffset = (instance, callback) =>
  observeElementOffset(instance, (offset, scrolling) => {
    if (instance.scrollElement?.getClientRects().length) callback(offset, scrolling);
  });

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
    observeElementRect: observeVisibleRect,
    observeElementOffset: observeVisibleOffset,
    measureElement: measureVisibleRow,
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
