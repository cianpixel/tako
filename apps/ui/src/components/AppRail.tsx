import React, { useEffect, useRef, useState } from 'react';
import { Bell, CalendarClock, Check, Ellipsis, Layers, ListTodo, LocateFixed, PanelLeftDashed, Settings2, SlidersHorizontal, Smartphone, Users } from 'lucide-react';
import { TakoTooltip } from './TakoTooltip';

export type RailView = 'workspaces' | 'activity' | 'tasks' | 'automations';
type RailPreferences = { tasks: boolean; automations: boolean; autoHide: boolean };
const preferenceKey = 'tako_app_rail_v1';
function preferences(): RailPreferences {
  try { const raw = JSON.parse(localStorage.getItem(preferenceKey) || '{}'); return { tasks: raw.tasks !== false, automations: raw.automations !== false, autoHide: raw.autoHide === true }; } catch { return { tasks: true, automations: true, autoHide: false }; }
}
export function AppRail({ active, onNavigate, onSettings, onReveal, onWidthChange }: { active: RailView; onNavigate: (view: RailView) => void; onSettings: (tab: 'general' | 'accounts' | 'remote') => void; onReveal: () => void; onWidthChange: (width: number) => void }) {
  const [prefs, setPrefs] = useState(preferences);
  const [menu, setMenu] = useState<'more' | 'customize' | 'account' | null>(null);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => onWidthChange(prefs.autoHide ? 0 : 40), [prefs.autoHide, onWidthChange]);
  const trigger = useRef<HTMLElement | null>(null);
  const close = (focus = false) => { setMenu(null); if (focus) trigger.current?.focus(); };
  useEffect(() => {
    if (!menu) return;
    const click = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(true); } };
    document.addEventListener('pointerdown',click); document.addEventListener('keydown',key);
    const frame = requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[role="menu"] button')?.focus());
    return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown',click); document.removeEventListener('keydown',key); };
  }, [menu]);
  const update = (patch: Partial<RailPreferences>) => { const next = { ...prefs, ...patch }; setPrefs(next); localStorage.setItem(preferenceKey,JSON.stringify(next)); };
  const button = (view: RailView, label: string, icon: React.ReactNode) => <TakoTooltip content={label} key={view}><button type="button" className="app-rail-button" aria-label={label} aria-current={active === view ? 'page' : undefined} data-app-rail-item={view} onClick={() => { close(); onNavigate(view); }}>{icon}</button></TakoTooltip>;
  const toggle = (value: typeof menu, target: HTMLElement) => { trigger.current=target; setMenu((previous) => previous === value ? null : value); };
  return <div className={`app-rail-slot hidden md:block ${prefs.autoHide ? 'is-auto-hide' : ''}`}><nav ref={ref} aria-label="Application navigation" className="app-rail" onKeyDown={(e) => {
    const toolbar = (e.target as HTMLElement).closest('[role="toolbar"]');
    if (!toolbar || (e.target as HTMLElement).closest('[role="menu"]')) return;
    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>('button[data-app-rail-item]')];
    const i = buttons.indexOf(e.target as HTMLButtonElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length-1 : e.key === 'ArrowDown' ? (i+1)%buttons.length : e.key === 'ArrowUp' ? (i-1+buttons.length)%buttons.length : -1;
    if (next>=0) { e.preventDefault(); buttons[next]?.focus(); }
  }}><div role="toolbar" aria-label="Navigation tools" aria-orientation="vertical" className="app-rail-tools"><div className="app-rail-top">
    {button('workspaces','Workspaces',<Layers size={15} strokeWidth={1.75} />)}{button('activity','Activity',<Bell size={15} strokeWidth={1.75} />)}{prefs.tasks && button('tasks','Tasks',<ListTodo size={15} strokeWidth={1.75} />)}{prefs.automations && button('automations','Automations',<CalendarClock size={15} strokeWidth={1.75} />)}
    <button data-app-rail-item="more" className="app-rail-button" aria-label="More pages" aria-expanded={menu==='more'} aria-haspopup="menu" onClick={(e) => toggle('more',e.currentTarget)}><Ellipsis size={15} /></button>
  </div><div className="app-rail-bottom"><TakoTooltip content="Reveal current workspace"><button data-app-rail-item="reveal" className="app-rail-button" aria-label="Reveal current workspace" onClick={onReveal}><LocateFixed size={15} strokeWidth={1.75} /></button></TakoTooltip><button data-app-rail-item="customize" className="app-rail-button" aria-label="Customize navigation" aria-haspopup="menu" aria-expanded={menu==='customize'} onClick={(e) => toggle('customize',e.currentTarget)}><SlidersHorizontal size={15} strokeWidth={1.75} /></button><button data-app-rail-item="account" className="app-rail-button" aria-label="Account menu" aria-haspopup="menu" aria-expanded={menu==='account'} onClick={(e) => toggle('account',e.currentTarget)}><span className="app-rail-avatar">T</span></button></div></div>
    {menu && <div role="menu" aria-label={menu === 'customize' ? 'Customize navigation' : menu === 'account' ? 'Account menu' : 'More pages'} className={`app-rail-menu tako-menu ${menu === 'more' ? 'at-top' : 'at-bottom'}`} onKeyDown={(e) => { const items=[...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')]; const i=items.indexOf(document.activeElement as HTMLButtonElement); const next=e.key==='ArrowDown'?(i+1)%items.length:e.key==='ArrowUp'?(i-1+items.length)%items.length:-1;if(next>=0){e.preventDefault();items[next].focus();} }}>
      {menu==='customize' ? <>{(['tasks','automations'] as const).map((id) => <button key={id} role="menuitemcheckbox" aria-checked={prefs[id]} onClick={() => update({[id]:!prefs[id]})}>{id==='tasks'?<ListTodo size={14}/>:<CalendarClock size={14}/>}<span className="flex-1">{id==='tasks'?'Tasks':'Automations'}</span>{prefs[id]&&<Check size={13}/>}</button>)}<div role="separator"/><button role="menuitemcheckbox" aria-checked={prefs.autoHide} onClick={() => update({autoHide:!prefs.autoHide})}><PanelLeftDashed size={14}/><span className="flex-1">Auto-hide rail</span>{prefs.autoHide&&<Check size={13}/>}</button></> : <>{menu==='more'&&<>{buttonMenu('Tasks',()=>onNavigate('tasks'),<ListTodo size={14}/>)}{buttonMenu('Automations',()=>onNavigate('automations'),<CalendarClock size={14}/>)}<div role="separator"/></>}{buttonMenu('Accounts & Providers',()=>onSettings('accounts'),<Users size={14}/>)}{buttonMenu('Mobile Remote',()=>onSettings('remote'),<Smartphone size={14}/>)}{buttonMenu('Settings',()=>onSettings('general'),<Settings2 size={14}/>)}</>}
    </div>}
  </nav></div>;
  function buttonMenu(label: string, run: () => void, icon: React.ReactNode) { return <button role="menuitem" onClick={() => { close(); run(); }}>{icon}{label}</button>; }
}
