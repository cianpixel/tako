import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

/** Shared Hub form: the fields scroll while its heading and actions stay visible. */
export function HubPortalDialog({
  title,
  description,
  busy,
  onClose,
  onSubmit,
  children,
  footer,
}: {
  title: string;
  description: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ busy, onClose });
  latest.current = { busy, onClose };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (
      ref.current?.querySelector<HTMLElement>('input') ||
      ref.current?.querySelector<HTMLElement>('button')
    )?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!latest.current.busy) latest.current.onClose();
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(
        ref.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),a[href]',
        ) || [],
      ).filter((element) => element.getClientRects().length);
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
      previous?.focus();
    };
  }, []);
  return (
    <div className="hub-modal-backdrop tako-backdrop">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="hub-modal tako-dialog"
      >
        <div className="hub-modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>{description}</p>
          </div>
          <button
            type="button"
            className="hub-icon-button"
            aria-label="Close dialog"
            disabled={busy}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
        <form onSubmit={onSubmit} className="hub-modal-form">
          <div className="hub-modal-body">{children}</div>
          <div className="hub-modal-footer">{footer}</div>
        </form>
      </div>
    </div>
  );
}

export function HubField({
  label,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="hub-field">
      <span>{label}</span>
      <input {...props} />
    </label>
  );
}
