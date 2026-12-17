import React from 'react';
import { MenuSurface } from './overlays/RadixOverlays';
export function AppRailMenu({
  anchor,
  align = 'start',
  label,
  width = 176,
  initialFocus = 'none',
  open = true,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  align?: 'start' | 'end';
  label: string;
  width?: number;
  initialFocus?: 'first' | 'last' | 'none';
  open?: boolean;
  onClose: (restoreFocus: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <MenuSurface
      anchor={anchor}
      open={open}
      side="right"
      sideOffset={8}
      align={align}
      holdPosition
      label={label}
      initialFocus={initialFocus}
      onClose={(restore) => onClose(restore ?? false)}
      className="app-rail-menu"
      style={{ width }}
    >
      {children}
    </MenuSurface>
  );
}
