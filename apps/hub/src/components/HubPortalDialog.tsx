import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import './hubPortal.css';
import { lockHubBackground } from './hubModalFocus';

/** Shared Hub form: the fields scroll while its heading and actions stay visible. */
export function HubPortalDialog({
  title,
  description,
  busy,
  onClose,
  onSubmit,
  children,
  footer,
  variant = 'form',
  layerClassName = '',
}: {
  title: string;
  description: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  variant?: 'form' | 'actions' | 'confirm';
  layerClassName?: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const formId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<number | null>(null);
  const latest = useRef({ busy, onClose });
  latest.current = { busy, onClose };
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = () => {
      if (!overlayRef.current) return;
      overlayRef.current.style.height = `${viewport.height}px`;
      overlayRef.current.style.top = `${viewport.offsetTop}px`;
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
    };
  }, []);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const releaseBackground = lockHubBackground();
    (
      ref.current?.querySelector<HTMLElement>('[role="switch"]') ||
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
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,a[href]',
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
      releaseBackground();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div
      ref={overlayRef}
      className={`hub-modal-backdrop ${layerClassName}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !latest.current.busy) latest.current.onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className={`hub-modal hub-modal-${variant}`}
        tabIndex={-1}
      >
        <div
          className="hub-sheet-grip"
          aria-hidden="true"
          onPointerDown={(event) => {
            if (latest.current.busy || !window.matchMedia('(max-width: 699px)').matches) return;
            dragStart.current = event.clientY;
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerUp={(event) => {
            if (
              dragStart.current !== null &&
              event.clientY - dragStart.current > 70 &&
              !latest.current.busy
            )
              latest.current.onClose();
            dragStart.current = null;
          }}
          onPointerCancel={() => {
            dragStart.current = null;
          }}
        >
          <span />
        </div>
        <form id={formId} onSubmit={onSubmit} className="hub-modal-form">
          <div className="hub-modal-header">
            <h2 id={titleId}>{title}</h2>
            {variant === 'actions' && (
              <button
                type="button"
                className="hub-icon-button"
                aria-label="Close dialog"
                disabled={busy}
                onClick={onClose}
              >
                <X size={18} />
              </button>
            )}
            {variant === 'form' && <div className="hub-modal-actions">{footer}</div>}
          </div>
          <div className="hub-modal-body">
            {description && (
              <p id={descriptionId} className="hub-modal-description">
                {description}
              </p>
            )}
            {children}
          </div>
          {variant === 'confirm' && footer && <div className="hub-modal-footer">{footer}</div>}
        </form>
      </div>
    </div>,
    document.querySelector('.hub-portal') || document.body,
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
