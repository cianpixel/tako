import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from '../i18n';

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  description?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  allowEmpty?: boolean;
}

export interface AlertOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
}

type DialogRequest =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (val: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (val: string | null) => void }
  | { kind: 'alert'; opts: AlertOptions; resolve: () => void };

type Listener = (req: DialogRequest | null) => void;

let currentListener: Listener | null = null;
const queue: DialogRequest[] = [];
let activeReq: DialogRequest | null = null;

function pumpQueue() {
  if (activeReq || queue.length === 0) return;
  activeReq = queue.shift() ?? null;
  currentListener?.(activeReq);
}

function enqueue(req: DialogRequest) {
  queue.push(req);
  pumpQueue();
}

export function showConfirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    enqueue({ kind: 'confirm', opts, resolve });
  });
}

export function showPrompt(opts: PromptOptions): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    enqueue({ kind: 'prompt', opts, resolve });
  });
}

export function showAlert(opts: AlertOptions): Promise<void> {
  return new Promise<void>((resolve) => {
    enqueue({ kind: 'alert', opts, resolve });
  });
}

export const AppDialogHost: React.FC = () => {
  const { t } = useTranslation();
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [inputValue, setInputValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    currentListener = (next) => {
      setReq(next);
      if (next?.kind === 'prompt') {
        setInputValue(next.opts.defaultValue ?? '');
      }
    };
    if (activeReq) {
      currentListener(activeReq);
    }
    return () => {
      currentListener = null;
    };
  }, []);

  useEffect(() => {
    if (req?.kind === 'prompt') {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 15);
      return () => clearTimeout(id);
    }
  }, [req]);

  const finish = (result: any) => {
    const cur = activeReq;
    if (!cur || cur !== req) return;
    activeReq = null;
    setReq(null);
    (cur.resolve as (v: any) => void)(result);
    pumpQueue();
  };

  useEffect(() => {
    if (!req) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (req.kind === 'confirm') finish(false);
        else if (req.kind === 'prompt') finish(null);
        else finish(undefined);
      } else if (e.key === 'Enter' && req.kind !== 'prompt') {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        e.stopPropagation();
        if (req.kind === 'confirm') finish(true);
        else finish(undefined);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [req]);

  if (!req) return null;

  const isConfirm = req.kind === 'confirm';
  const isDanger = isConfirm && req.opts.danger;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center tako-backdrop p-4 select-none"
      onClick={() => {
        if (req.kind === 'confirm') finish(false);
        else if (req.kind === 'prompt') finish(null);
        else finish(undefined);
      }}
    >
      <div
        role={isConfirm ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={req.opts.title}
        className={`w-full ${isConfirm ? 'max-w-[420px] rounded-[12px] p-6' : 'max-w-[400px] rounded-[12px] overflow-hidden'} tako-dialog text-xs`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={isConfirm ? 'flex flex-col gap-0.5 text-left' : 'px-5 pt-4 pb-2 flex items-center justify-between gap-2'}>
          <div className={isConfirm ? 'min-w-0' : 'flex items-center gap-2 min-w-0'}>
            <h3 className={`${isConfirm ? 'text-[15px] leading-snug' : 'text-[13px]'} font-semibold text-[#f0f0f0] truncate`}>
              {req.opts.title}
            </h3>
            {isConfirm && req.opts.description && (
              <p className="text-[13px] leading-normal text-[#acacac] whitespace-pre-line">
                {req.opts.description}
              </p>
            )}
          </div>
          {!isConfirm && (
            <button
              type="button"
              onClick={() => {
                if (req.kind === 'prompt') finish(null);
                else finish(undefined);
              }}
              className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (req.kind === 'prompt') {
              if (!req.opts.allowEmpty && !inputValue.trim()) return;
              finish(inputValue);
            } else if (req.kind === 'confirm') {
              finish(true);
            } else {
              finish(undefined);
            }
          }}
          className={isConfirm ? 'mt-6' : 'p-4 space-y-4'}
        >
          {!isConfirm && req.opts.description && (
            <p className="text-xs text-[#acacac] leading-relaxed whitespace-pre-line">{req.opts.description}</p>
          )}

          {req.kind === 'prompt' && (
            <input
              ref={inputRef}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={req.opts.placeholder}
              spellCheck={false}
              className="w-full px-3 py-2 rounded-lg bg-[#0a0a0a] border border-white/[0.1] text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.25]"
            />
          )}

          <div className={isConfirm ? 'flex items-center justify-end gap-2' : 'flex items-center justify-end gap-2 pt-1'}>
            {req.kind !== 'alert' && (
              <button
                type="button"
                onClick={() => finish(req.kind === 'confirm' ? false : null)}
                autoFocus={isConfirm}
                className={isConfirm
                  ? 'h-8 rounded-md border border-white/[0.18] bg-white/[0.03] px-3 text-[13px] font-medium text-[#f0f0f0] hover:bg-white/[0.08] focus-visible:ring-[3px] focus-visible:ring-white/30 cursor-pointer'
                  : 'px-3 py-1.5 rounded-lg text-[11px] font-medium text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer'}
              >
                {req.opts.cancelLabel || t('common.cancel', 'Cancel')}
              </button>
            )}
            <button
              type="submit"
              disabled={req.kind === 'prompt' && !req.opts.allowEmpty && !inputValue.trim()}
              className={isConfirm
                ? `h-8 rounded-md px-3 text-[13px] font-medium cursor-pointer ${isDanger ? 'bg-[#a84a4a] text-white hover:bg-[#b55454]' : 'bg-[#f0f0f0] text-[#0a0a0a] hover:bg-white'}`
                : 'px-3.5 py-1.5 rounded-lg text-[11px] font-semibold disabled:opacity-40 cursor-pointer bg-[#f0f0f0] hover:bg-white text-[#0a0a0a]'}
            >
              {req.opts.confirmLabel || (req.kind === 'alert' ? t('common.ok', 'OK') : t('common.confirm', 'Confirm'))}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
