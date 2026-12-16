import React, { useRef } from 'react';
import type { PaneDivider } from '../utils/paneTree';

export function PaneDividers({ dividers, onResize }: { dividers: PaneDivider[]; onResize: (id: string, ratio: number) => void }) {
  const container=useRef<HTMLDivElement>(null);
  return <div ref={container} className="pane-divider-layer">{dividers.map((divider)=><div key={divider.id} role="separator" tabIndex={0} aria-label="Resize split pane" aria-orientation={divider.direction==='vertical'?'vertical':'horizontal'} aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round(divider.ratio*100)} className={`pane-divider ${divider.direction}`} style={divider.direction==='vertical'?{left:`${divider.x+divider.width*divider.ratio}%`,top:`${divider.y}%`,height:`${divider.height}%`}:{left:`${divider.x}%`,top:`${divider.y+divider.height*divider.ratio}%`,width:`${divider.width}%`}} onDoubleClick={()=>onResize(divider.id,.5)} onKeyDown={(e)=>{const step=e.shiftKey ? .1 : .02;if(['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(e.key)){e.preventDefault();onResize(divider.id,divider.ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-step:step));}}} onPointerDown={(e)=>{
    e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
    const box=container.current!.getBoundingClientRect(),vertical=divider.direction==='vertical';
    const move=(event:PointerEvent)=>{const fraction=vertical?(event.clientX-box.left)/box.width:(event.clientY-box.top)/box.height;onResize(divider.id,(fraction*100-(vertical?divider.x:divider.y))/(vertical?divider.width:divider.height));};
    const target=e.currentTarget;
    const stop=()=>{target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',stop);target.removeEventListener('pointercancel',stop);};
    target.addEventListener('pointermove',move);target.addEventListener('pointerup',stop);target.addEventListener('pointercancel',stop);
  }}/> )}</div>;
}
