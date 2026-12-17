import React, { useId, useRef } from 'react';
import { ModalSurface } from './overlays/RadixOverlays';
import { X } from 'lucide-react';

/** Shared shell for workspace-style forms, including focus and keyboard handling. */
export function WorkspaceDialog({
  title,
  closeLabel,
  busy = false,
  suspended = false,
  onClose,
  initialFocus,
  children,
}: {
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
  return (
    <ModalSurface
      title={title}
      busy={busy}
      suspended={suspended}
      initialFocus={initialFocus}
      onClose={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 sm:p-6"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        className="worktree-composer tako-dialog flex w-full max-w-lg max-h-[min(85dvh,720px)] flex-col overflow-hidden rounded-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between px-6 pt-5 pb-3">
          <h2 id={titleId} className="text-base font-semibold">
            {title}
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={closeLabel}
            className="wt-icon-button"
          >
            <X size={16} />
          </button>
        </header>
        {children}
      </div>
    </ModalSurface>
  );
}
