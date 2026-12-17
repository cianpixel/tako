import React, { useEffect, useId, useRef } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { useHubOverlayPresence } from './HubOverlayPresence';
import { lockHubBackground } from './hubModalFocus';
import { X } from 'lucide-react';
import './hubPortal.css';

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
  const presence = useHubOverlayPresence();
  useEffect(() => lockHubBackground(), []);
  const opener = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  return (
    <Dialog.Root
      open={presence.open}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal
        container={document.querySelector<HTMLElement>('.hub-portal') || document.body}
      >
        <Dialog.Overlay asChild>
          <div ref={overlayRef} className={`hub-modal-backdrop ${layerClassName}`}>
            <Dialog.Content
              asChild
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                ref.current?.querySelector<HTMLElement>('[role="switch"],input,button')?.focus();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (opener.current?.isConnected) opener.current.focus();
              }}
              onEscapeKeyDown={(event) => {
                if (busy) event.preventDefault();
              }}
              onInteractOutside={(event) => {
                if (busy) event.preventDefault();
              }}
            >
              <div
                ref={(element) => {
                  ref.current = element;
                  presence.register(element);
                }}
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
                    if (latest.current.busy || !window.matchMedia('(max-width: 699px)').matches)
                      return;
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
                    <Dialog.Title asChild>
                      <h2 id={titleId}>{title}</h2>
                    </Dialog.Title>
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
                      <Dialog.Description asChild>
                        <p id={descriptionId} className="hub-modal-description">
                          {description}
                        </p>
                      </Dialog.Description>
                    )}
                    {children}
                  </div>
                  {variant !== 'form' && footer && <div className="hub-modal-footer">{footer}</div>}
                </form>
              </div>
            </Dialog.Content>
          </div>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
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
