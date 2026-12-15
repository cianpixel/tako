import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface TakoSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface TakoSelectProps {
  ariaLabel?: string;
  value: string;
  options: TakoSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  size?: 'sm' | 'md';
  mono?: boolean;
  align?: 'left' | 'right';
}

export const TakoSelect: React.FC<TakoSelectProps> = ({
  ariaLabel,
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  className = '',
  menuClassName = '',
  size = 'md',
  mono = false,
  align = 'left',
}) => {
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    minWidth: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => o.value === value);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(248, options.length * 30 + 12);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    const minWidth = Math.max(rect.width, 160);
    let left = align === 'right' ? rect.right - minWidth : rect.left;
    if (left + minWidth > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - minWidth - 8);
    }
    if (left < 8) left = 8;
    setPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left,
      minWidth,
      openUp,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const idx = options.findIndex((o) => o.value === value);
    setHighlightIdx(idx >= 0 ? idx : 0);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((prev) => (prev + 1) % Math.max(1, options.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((prev) => (prev - 1 + options.length) % Math.max(1, options.length));
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const opt = options[highlightIdx];
        if (opt && !opt.disabled) {
          onChange(opt.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    const onReposition = () => updatePosition();
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, highlightIdx, options, onChange]);

  const heightCls = size === 'sm' ? 'h-7 px-2 text-[11px]' : 'h-8 px-2.5 text-xs';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={`inline-flex items-center justify-between gap-2 rounded-md border border-white/[0.1] bg-[#171717] hover:bg-white/[0.06] text-[#f0f0f0] transition-colors focus:outline-none focus:border-white/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${heightCls} ${
          mono ? 'font-mono' : ''
        } ${className}`}
      >
        <span className="truncate text-left">
          {selectedOption?.label ?? placeholder ?? ''}
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 text-[#acacac] transition-transform duration-150 ${
            open ? 'rotate-180 text-[#f0f0f0]' : ''
          }`}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-tako-select-portal="true"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              minWidth: pos.minWidth,
              maxWidth: 'min(360px, calc(100vw - 16px))',
              transform: pos.openUp ? 'translateY(-100%)' : undefined,
            }}
            className={`z-[90] rounded-[10px] p-[5px] tako-menu max-h-60 overflow-y-auto space-y-0.5 text-xs text-[#e5e5e5] ${
              mono ? 'font-mono' : ''
            } ${menuClassName}`}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightIdx;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isHighlighted
                      ? 'bg-white/[0.1] text-[#f0f0f0]'
                      : isSelected
                        ? 'bg-white/[0.06] text-[#f0f0f0]'
                        : 'text-[#d4d4d4] hover:bg-white/[0.08] hover:text-[#f0f0f0]'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && <Check className="size-3.5 shrink-0 text-[#f0f0f0]" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
};
