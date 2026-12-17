import { useInspectorActive } from './InspectorActivity';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MenuSurface } from '../overlays/RadixOverlays';

export const ORCA_MENU_SURFACE =
  'tako-menu-enter rounded-[12px] border border-white/[0.09] bg-[#171717] p-[6px] text-[#f0f0f0] shadow-[0_12px_32px_rgba(0,0,0,0.45)]';

export const ORCA_MENU_ITEM =
  'relative flex w-full cursor-default items-center gap-2 rounded-md px-2.5 py-[5px] text-left text-[13px] leading-4 font-normal text-[#f0f0f0] outline-none select-none hover:bg-white/[0.14] focus:bg-white/[0.14] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-[15px] [&_svg:not([class*="text-"])]:text-[#acacac] [&_svg]:stroke-[1.5]';

export const ORCA_MENU_ITEM_COMPACT =
  'relative flex w-full cursor-default items-center gap-2 rounded-md px-2.5 py-1 text-left text-[13px] leading-4 font-normal text-[#f0f0f0] outline-none select-none hover:bg-white/[0.14] focus:bg-white/[0.14] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-[15px] [&_svg:not([class*="text-"])]:text-[#acacac] [&_svg]:stroke-[1.5]';

export const ORCA_MENU_RADIO_COMPACT =
  'relative flex w-full cursor-default items-start gap-2 rounded-md py-1 pr-2.5 pl-8 text-left text-[13px] leading-4 font-normal text-[#f0f0f0] outline-none select-none hover:bg-white/[0.14] focus:bg-white/[0.14] disabled:pointer-events-none disabled:opacity-40';

export const ORCA_MENU_SEPARATOR = '-mx-[6px] my-[6px] h-px bg-white/10';
export const ORCA_MENU_SEPARATOR_COMPACT = '-mx-[6px] my-[5px] h-px bg-white/10';
export const ORCA_MENU_LABEL = 'px-2.5 pt-[5px] pb-[3px] text-[11px] leading-4 font-semibold text-[#acacac] select-none';

export function SourceControlMenuPortal({anchorRef,open,align='start',sideOffset=4,className='',onClose,children}:{anchorRef:React.RefObject<HTMLElement|null>;open:boolean;align?:'start'|'end';sideOffset?:number;className?:string;onClose:()=>void;children:React.ReactNode;}) {
 const active=useInspectorActive();
 useEffect(()=>{if(!active&&open)onClose();},[active,open,onClose]);
 return <MenuSurface open={open&&active} anchor={anchorRef.current} align={align} sideOffset={sideOffset} onClose={onClose} className={`z-[100] max-h-[calc(100dvh-16px)] overflow-y-auto ${ORCA_MENU_SURFACE} ${className}`}>{children}</MenuSurface>;
}
