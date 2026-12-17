import React, { useId } from 'react';
import * as Select from 'radix-ui/select';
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
  const empty = useId();
  const encode = (v: string) => (v === '' ? empty : v);
  const selected = options.some((option) => option.value === value);
  return (
    <Select.Root
      value={selected ? encode(value) : ''}
      onValueChange={(next) => onChange(next === empty ? '' : next)}
      disabled={disabled}
    >
      <Select.Trigger
        aria-label={ariaLabel}
        className={`inline-flex items-center justify-between gap-2 rounded-md border border-white/10 bg-[#171717] text-[#f0f0f0] hover:bg-white/6 focus:outline-none focus:border-white/25 disabled:opacity-40 ${size === 'sm' ? 'h-7 px-2 text-[11px]' : 'h-8 px-2.5 text-xs'} ${mono ? 'font-mono' : ''} ${className}`}
      >
        <Select.Value placeholder={placeholder} />
        <Select.Icon>
          <ChevronDown size={13} className="shrink-0 text-[#acacac]" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          align={align === 'right' ? 'end' : 'start'}
          collisionPadding={8}
          className={`radix-select-surface z-[150] overflow-hidden rounded-[10px] border border-white/10 bg-[#171717] p-[5px] text-xs text-[#e5e5e5] shadow-[0_12px_32px_rgba(0,0,0,.45)] ${mono ? 'font-mono' : ''} ${menuClassName}`}
          style={{
            minWidth: 'max(160px,var(--radix-select-trigger-width))',
            maxHeight: 'min(248px,var(--radix-select-content-available-height))',
          }}
        >
          <Select.Viewport>
            {options.map((option, index) => (
              <Select.Item
                key={`${option.value}-${index}`}
                value={encode(option.value)}
                disabled={option.disabled}
                className="relative flex w-full cursor-default items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left outline-none data-[highlighted]:bg-white/10 data-[state=checked]:text-[#f0f0f0] data-[disabled]:opacity-40"
              >
                <Select.ItemText>{option.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check size={14} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
};
