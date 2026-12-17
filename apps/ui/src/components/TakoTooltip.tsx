import React from 'react';
import * as Tooltip from 'radix-ui/tooltip';
interface TakoTooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  sideOffset?: number;
  delayMs?: number;
  children: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
}
export const TakoTooltip: React.FC<TakoTooltipProps> = ({
  content,
  side = 'bottom',
  sideOffset = 8,
  delayMs = 600,
  children,
}) => (
  <Tooltip.Provider delayDuration={delayMs} skipDelayDuration={0} disableHoverableContent>
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={sideOffset}
          collisionPadding={8}
          className="radix-tooltip relative z-[150] rounded-md bg-[#f0f0f0] px-3 py-1.5 text-xs font-normal leading-tight text-[#0a0a0a] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
        >
          {content}
          <Tooltip.Arrow width={10} height={5} className="fill-[#f0f0f0]" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>
);
