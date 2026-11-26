import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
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
    activeReq = null;
    setReq(null);
    if (cur) {
      (cur.resolve as (v: any) => void)(result);
    }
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

  const isDanger = req.kind === 'confirm' && req.opts.danger;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center orca-backdrop p-4 select-none"
      onClick={() => {
        if (req.kind === 'confirm') finish(false);
        else if (req.kind === 'prompt') finish(null);
        else finish(undefined);
      }}
    >
      <div
        className="w-full max-w-[400px] rounded-[10px] orca-dialog overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isDanger && <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />}
            <h3 className="text-[13px] font-semibold text-[#f4f4f5] truncate">{req.opts.title}</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              if (req.kind === 'confirm') finish(false);
              else if (req.kind === 'prompt') finish(null);
              else finish(undefined);
            }}
            className="p-1 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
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
          className="p-4 space-y-4"
        >
          {req.opts.description && (
            <p className="text-xs text-[#a1a1aa] leading-relaxed whitespace-pre-line">{req.opts.description}</p>
          )}

          {req.kind === 'prompt' && (
            <input
              ref={inputRef}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={req.opts.placeholder}
              spellCheck={false}
              className="w-full px-3 py-2 rounded-lg bg-[#0a0a0c] border border-white/[0.1] text-xs text-[#f4f4f5] placeholder:text-[#636369] focus:outline-none focus:border-white/[0.25]"
            />
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            {req.kind !== 'alert' && (
              <button
                type="button"
                onClick={() => finish(req.kind === 'confirm' ? false : null)}
                className="px-3 py-1.5 rounded-lg text-[11px] font-medium text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-white/[0.05] cursor-pointer"
              >
                {req.opts.cancelLabel || t('common.cancel', 'Cancel')}
              </button>
            )}
            <button
              type="submit"
              disabled={req.kind === 'prompt' && !req.opts.allowEmpty && !inputValue.trim()}
              className={`px-3.5 py-1.5 rounded-lg text-[11px] font-semibold disabled:opacity-40 cursor-pointer ${
                isDanger
                  ? 'bg-red-600/90 hover:bg-red-500 text-white'
                  : 'bg-[#f0f0f0] hover:bg-white text-[#09090b]'
              }`}
            >
              {req.opts.confirmLabel || (req.kind === 'alert' ? t('common.ok', 'OK') : t('common.confirm', 'Confirm'))}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
