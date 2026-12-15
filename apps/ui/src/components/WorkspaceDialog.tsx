import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

/** Shared shell for workspace-style forms, including focus and keyboard handling. */
export function WorkspaceDialog({ title, closeLabel, busy = false, suspended = false, onClose, initialFocus, children }: {
  title: string;
  closeLabel: string;
  busy?: boolean;
  suspended?: boolean;
  onClose: () => void;
  initialFocus?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const state = useRef({ busy, suspended, onClose });
  state.current = { busy, suspended, onClose };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => initialFocus?.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || state.current.suspended || document.querySelector('[role="listbox"]')) return;
      if (event.key === 'Escape' && !state.current.busy) { event.preventDefault(); state.current.onClose(); }
      if (event.key !== 'Tab') return;
      const nodes = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') || []).filter((node) => node.getClientRects().length);
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', onKey); if (previous?.isConnected) previous.focus(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 sm:p-6" onClick={() => { if (!busy) onClose(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy} className="worktree-composer tako-dialog flex w-full max-w-lg max-h-[min(85dvh,720px)] flex-col overflow-hidden rounded-xl" onClick={(event) => event.stopPropagation()}>
        <header className="flex shrink-0 items-center justify-between px-6 pt-5 pb-3">
          <h2 id={titleId} className="text-base font-semibold">{title}</h2>
          <button type="button" disabled={busy} onClick={onClose} aria-label={closeLabel} className="wt-icon-button"><X size={16} /></button>
        </header>
        {children}
      </div>
    </div>
  );
}
