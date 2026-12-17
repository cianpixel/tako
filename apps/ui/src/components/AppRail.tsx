import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Blocks,
  BookOpen,
  CalendarClock,
  Check,
  ChevronRight,
  Ellipsis,
  ExternalLink,
  Files,
  Keyboard,
  Layers,
  List,
  LocateFixed,
  LogIn,
  LogOut,
  MessageSquareText,
  PanelLeftDashed,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Smartphone,
} from 'lucide-react';
import { TakoTooltip } from './TakoTooltip';
import { AppRailMenu } from './AppRailMenu';
import { api, type Account, type TerminalInfo } from '../api/client';
import type { SettingsTabId } from './SettingsModal';
import { notificationStore } from '../utils/notifications';
import { activityInboxEntries, mergeActivityHistory } from '../utils/activityInbox';
import { activityMarksStorageKey, readActivityMarks, refreshActivityMarks } from '../utils/activityMarks';
import { useAppRailAutoHide } from '../hooks/useAppRailAutoHide';
import { RetainedOverlay, MenuSub, MenuSubTrigger, MenuSubContent } from './overlays/RadixOverlays';
import { useDocumentVisible } from '../hooks/useDocumentVisible';
import { showAlert, showConfirm } from './AppDialog';

export type RailDestination =
  'tasks' | 'automations' | 'artifacts' | 'skills' | 'plugins' | 'mobile';
export type RailView = 'workspaces' | 'activity' | RailDestination;
type RailPreferences = Record<RailDestination, boolean> & { autoHide: boolean };
const preferenceKey = 'tako_app_rail_v1';
const destinations: { id: RailDestination; label: string; icon: typeof List }[] = [
  { id: 'tasks', label: 'Tasks', icon: List },
  { id: 'automations', label: 'Automations', icon: CalendarClock },
  { id: 'artifacts', label: 'Artifacts', icon: Files },
  { id: 'skills', label: 'Skills', icon: BookOpen },
  { id: 'plugins', label: 'Plugins', icon: Blocks },
  { id: 'mobile', label: 'Tako Mobile', icon: Smartphone },
];
function preferences(): RailPreferences {
  try {
    const raw = JSON.parse(localStorage.getItem(preferenceKey) || '{}') || {};
    return Object.fromEntries([
      ...destinations.map(({ id }) => [
        id,
        typeof raw[id] === 'boolean' ? raw[id] : id === 'tasks' || id === 'automations',
      ]),
      ['autoHide', raw.autoHide === true],
    ]) as RailPreferences;
  } catch {
    return {
      tasks: true,
      automations: true,
      artifacts: false,
      skills: false,
      plugins: false,
      mobile: false,
      autoHide: false,
    };
  }
}
type MenuState = {
  kind: 'customize' | 'more' | 'account';
  anchor: HTMLButtonElement;
  focus: 'first' | 'last' | 'none';
};

export function AppRail({
  active,
  terminals = [],
  accounts = [],
  scope = 'local',
  onNavigate,
  onSettings,
  onReveal,
  onWidthChange,
}: {
  active: RailView | null;
  terminals?: TerminalInfo[];
  accounts?: Account[];
  scope?: string;
  onNavigate: (view: RailView) => void;
  onSettings: (tab: SettingsTabId) => void;
  onReveal: () => void;
  onWidthChange: (width: number) => void;
}) {
  const visible = useDocumentVisible();
  const qc = useQueryClient();
  const hub = useQuery({
    queryKey: ['rail-hub-profile', scope],
    queryFn: api.getHubStatus,
    enabled: visible,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });
  const activityHistory = useQuery({ queryKey: ['activity-history', scope || 'local'], queryFn: api.getActivityHistory, enabled: visible, staleTime: 30_000, refetchOnWindowFocus: true });
  const notifications = useSyncExternalStore(
    notificationStore.subscribe,
    notificationStore.getSnapshot
  );
  const [activityTick, refreshActivity] = useState(0);
  const [prefs, setPrefs] = useState(preferences);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [lastFocused, setLastFocused] = useState('workspaces');
  const [height, setHeight] = useState(800);
  const navRef = useRef<HTMLElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const { peeking, lipHandlers, navHandlers } = useAppRailAutoHide(
    prefs.autoHide,
    navRef,
    menu !== null
  );
  const close = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) menuTrigger.current?.focus({ preventScroll: true });
    else
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          menuTrigger.current?.focus({ preventScroll: true });
      });
  }, []);
  useEffect(() => {
    const refresh = () => refreshActivity((tick) => tick + 1);
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 30000);
    window.addEventListener('tako:activity-inbox-marks', refresh);
    const storage = (event: StorageEvent) => {
      if (event.key === preferenceKey) setPrefs(preferences());
      else if (event.key === activityMarksStorageKey()) refresh();
    };
    window.addEventListener('storage', storage);
    void refreshActivityMarks();
    return () => {
      clearInterval(timer);
      window.removeEventListener('tako:activity-inbox-marks', refresh);
      window.removeEventListener('storage', storage);
    };
  }, []);
  useEffect(() => onWidthChange(prefs.autoHide ? 0 : 40), [prefs.autoHide, onWidthChange]);
  useEffect(() => {
    const element = slotRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const marks = readActivityMarks();
  void activityTick;
  const attention = activityInboxEntries(
    terminals,
    accounts,
    [],
    mergeActivityHistory(notifications.history, activityHistory.data?.items ?? []),
    marks
  ).some((entry) => entry.todo || !entry.read);
  const shown = destinations.filter(({ id }) => prefs[id]);
  const capacity = Math.max(0, Math.floor((height - 194) / 42));
  const railDestinations = shown.slice(0, capacity);
  const overflow = shown.slice(capacity);
  const destinationMenuKind =
    menu && menu.kind !== 'account' ? menu.kind : overflow.length ? 'more' : 'customize';
  const focusIds = [
    'workspaces',
    'activity',
    ...railDestinations.map(({ id }) => id),
    destinationMenuKind,
    'reveal',
    'account',
  ];
  const tabStop = focusIds.includes(lastFocused) ? lastFocused : 'workspaces';
  const accountName = hub.data?.linked ? hub.data.owner_username || 'Tako account' : null;
  const update = (patch: Partial<RailPreferences>) =>
    setPrefs((previous) => {
      const next = { ...previous, ...patch };
      localStorage.setItem(preferenceKey, JSON.stringify(next));
      return next;
    });
  const openMenu = (
    kind: MenuState['kind'],
    anchor: HTMLButtonElement,
    focus: MenuState['focus'] = 'none'
  ) => {
    menuTrigger.current = anchor;
    setMenu((previous) => (previous?.kind === kind ? null : { kind, anchor, focus }));
  };
  const navigate = (view: RailView) => {
    close(false);
    onNavigate(view);
  };
  const run = (action: () => void) => {
    close(false);
    action();
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        menuTrigger.current?.focus({ preventScroll: true });
    });
  };
  const external = (url: string) => {
    if (window.takoDesktop)
      void window.takoDesktop
        .OpenURL(url)
        .catch((error) => showAlert({ title: 'Could not open link', description: String(error) }));
    else window.open(url, '_blank', 'noopener,noreferrer');
  };
  const signOut = async () => {
    if (
      !(await showConfirm({
        title: 'Sign out of Tako Hub?',
        description:
          'This computer will disconnect from its Hub account. Active terminals keep running. Devices using the Hub will lose their connection to this computer.',
        confirmLabel: 'Sign out',
      }))
    )
      return;
    try {
      await api.disconnectHub();
      await qc.invalidateQueries({ queryKey: ['rail-hub-profile', scope] });
      await qc.invalidateQueries({ queryKey: ['remote-hub-status'] });
    } catch (error) {
      await showAlert({ title: 'Could not sign out', description: String(error) });
    }
  };
  const checkUpdates = async () => {
    try {
      const result = await api.checkUpdate();
      await showAlert({
        title: result.available ? 'Update available' : 'Check for updates',
        description: result.available
          ? `Tako ${result.latest_version} is available. Open Settings to download and install it.`
          : `Tako ${result.current_version} is up to date.`,
      });
      if (result.available) onSettings('general');
    } catch (error) {
      await showAlert({ title: 'Could not check for updates', description: String(error) });
    }
  };
  const button = (
    id: string,
    label: string,
    icon: React.ReactNode,
    action: () => void,
    menuKind?: MenuState['kind']
  ) => (
    <TakoTooltip
      key={menuKind && menuKind !== 'account' ? 'destinations-menu' : id}
      content={label}
      side="right"
      sideOffset={6}
    >
      <button
        type="button"
        className="app-rail-button"
        data-app-rail-item={id}
        tabIndex={tabStop === id ? 0 : -1}
        aria-label={label}
        aria-current={active === id ? 'page' : undefined}
        aria-haspopup={menuKind ? 'menu' : undefined}
        aria-expanded={menuKind ? menu?.kind === menuKind : undefined}
        onFocus={() => setLastFocused(id)}
        onPointerDown={(event) => {
          if (menuKind && event.button === 0 && !event.ctrlKey) { event.preventDefault(); openMenu(menuKind, event.currentTarget, 'none'); }
        }}
        onClick={(event) => { if (!menuKind) action(); else if (event.detail === 0) openMenu(menuKind, event.currentTarget, 'first'); }}
        onKeyDown={(event) => {
          if (menuKind && (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowDown' && id === 'account'))) {
            event.preventDefault();
            event.stopPropagation();
            openMenu(menuKind, event.currentTarget, 'first');
          }
        }}
      >
        {icon}
      </button>
    </TakoTooltip>
  );
  const customizeRows = (
    <>
      {destinations.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          role="menuitemcheckbox"
          aria-checked={prefs[id]}
          onClick={() => update({ [id]: !prefs[id] })}
        >
          <Icon size={14} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <Check size={14} className={prefs[id] ? '' : 'invisible'} />
        </button>
      ))}
      <div role="separator" />
      <button
        role="menuitemcheckbox"
        aria-checked={prefs.autoHide}
        onClick={() => update({ autoHide: !prefs.autoHide })}
      >
        <PanelLeftDashed size={14} />
        <span className="flex-1">Auto-hide rail</span>
        <Check size={14} className={prefs.autoHide ? '' : 'invisible'} />
      </button>
    </>
  );
  const item = (label: string, icon: React.ReactNode, action: () => void, shortcut?: string) => (
    <button key={label} role="menuitem" onClick={() => run(action)}>
      {icon}
      <span className="min-w-0 flex-1">{label}</span>
      {shortcut && <span className="text-[10px] text-[#acacac]">{shortcut}</span>}
    </button>
  );
  return (
    <div
      ref={slotRef}
      className={`app-rail-slot hidden md:block ${prefs.autoHide ? 'is-auto-hide' : ''}`}
      data-app-rail-auto-hide={prefs.autoHide ? (peeking ? 'peeking' : 'hidden') : undefined}
    >
      {prefs.autoHide && <div className="app-rail-edge-lip" {...lipHandlers} aria-hidden="true" />}
      <nav
        ref={navRef}
        aria-label="Application navigation"
        className="app-rail"
        {...navHandlers}
        onKeyDown={(event) => {
          if (!(event.target as HTMLElement).matches('[data-app-rail-item]')) return;
          const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-app-rail-item]'),
          ];
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : event.key === 'ArrowDown'
                  ? (index + 1) % buttons.length
                  : event.key === 'ArrowUp'
                    ? (index - 1 + buttons.length) % buttons.length
                    : -1;
          if (next >= 0) {
            event.preventDefault();
            buttons[next]?.focus();
          }
        }}
      >
        <div
          role="toolbar"
          aria-label="Navigation tools"
          aria-orientation="vertical"
          className="app-rail-tools"
        >
          <div className="app-rail-top">
            {button('workspaces', 'Workspaces', <Layers size={15} strokeWidth={1.75} />, () =>
              navigate('workspaces')
            )}
            {button(
              'activity',
              'Activity',
              <>
                <Bell size={15} strokeWidth={1.75} />
                {attention && <span aria-hidden="true" className="app-rail-unread" />}
                <span className="sr-only">{attention ? 'New activity' : ''}</span>
              </>,
              () => navigate('activity')
            )}
            {railDestinations.map(({ id, label, icon: Icon }) =>
              button(id, label, <Icon size={15} strokeWidth={1.75} />, () => navigate(id))
            )}
            {destinationMenuKind === 'more'
              ? button(
                  'more',
                  'More pages',
                  <Ellipsis size={15} strokeWidth={1.75} />,
                  () => {},
                  'more'
                )
              : button(
                  'customize',
                  'Customize navigation',
                  <Ellipsis size={15} strokeWidth={1.75} />,
                  () => {},
                  'customize'
                )}
          </div>
          <div className="app-rail-bottom">
            {button(
              'reveal',
              'Reveal current workspace',
              <LocateFixed size={15} strokeWidth={1.75} />,
              onReveal
            )}
            {button(
              'account',
              accountName ? 'Account menu' : 'Settings',
              accountName ? (
                <span className="app-rail-avatar">
                  {Array.from(accountName)[0]?.toLocaleUpperCase()}
                </span>
              ) : (
                <Settings size={15} strokeWidth={1.75} />
              ),
              () => {},
              'account'
            )}
          </div>
        </div>
      </nav>
      {(['navigation', 'account'] as const).map((group) => {
        const shownMenu = group === 'account' ? (menu?.kind === 'account' ? menu : null) : (menu && menu.kind !== 'account' ? menu : null);
        return <RetainedOverlay key={group}>{shownMenu ? (
          <AppRailMenu
            key={shownMenu.kind}
            anchor={shownMenu.anchor}
            align={shownMenu.kind === 'account' ? 'end' : 'start'}
            label={
              shownMenu.kind === 'account'
                ? 'Account menu'
                : shownMenu.kind === 'more'
                  ? 'More pages'
                  : 'Customize navigation'
            }
            width={shownMenu.kind === 'account' || shownMenu.kind === 'more' ? 208 : 176}
            initialFocus={shownMenu.focus}
            onClose={close}
          >
            {shownMenu.kind === 'customize' ? (
              customizeRows
            ) : shownMenu.kind === 'more' ? (
              <>
                {overflow.map(({ id, label, icon: Icon }) =>
                  item(label, <Icon size={14} />, () => navigate(id))
                )}
                <div role="separator" />
                <MenuSub><MenuSubTrigger asChild><button role="menuitem"><SlidersHorizontal size={14}/><span className="flex-1">Customize navigation</span><ChevronRight size={12}/></button></MenuSubTrigger><MenuSubContent aria-label="Customize navigation" className="app-rail-menu" style={{width:176}} sideOffset={8}>{customizeRows}</MenuSubContent></MenuSub>
              </>
            ) : (
              <>
                {accountName ? (
                  <>
                    <div className="app-rail-account-summary">
                      <span className="app-rail-avatar">
                        {Array.from(accountName)[0]?.toLocaleUpperCase()}
                      </span>
                      <span className="min-w-0 truncate" title={accountName}>
                        {accountName}
                      </span>
                    </div>
                    <div role="separator" />
                  </>
                ) : scope === 'local' ? (
                  <>
                    {item('Sign in', <LogIn size={14} />, () => onSettings('remote'))}
                    <div role="separator" />
                  </>
                ) : null}
                {item('Settings', <Settings size={14} />, () => onSettings('general'), 'Ctrl+,')}
                <div role="separator" />
                {item('Keyboard Shortcuts', <Keyboard size={14} />, () => onSettings('shortcuts'))}
                {item('Send Feedback', <MessageSquareText size={14} />, () =>
                  external('https://github.com/cianpixel/tako/issues/new')
                )}
                {item('Documentation', <BookOpen size={14} />, () =>
                  external('https://github.com/cianpixel/tako#readme')
                )}
                {item('Changelog', <ExternalLink size={14} />, () =>
                  external('https://github.com/cianpixel/tako/releases')
                )}
                {item(
                  'GitHub',
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M9 19c-4.3 1.3-4.3-2.5-6-3m12 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 19 4.77 5.07 5.07 0 0 0 18.91 1S17.73.65 15 2.48a13.38 13.38 0 0 0-7 0C5.27.65 4.09 1 4.09 1A5.07 5.07 0 0 0 4 4.77 5.44 5.44 0 0 0 2.5 8.55c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 8 18.13V22" />
                  </svg>,
                  () => external('https://github.com/cianpixel/tako')
                )}
                <div role="separator" />
                {item('Check for updates', <RefreshCw size={14} />, () => {
                  void checkUpdates();
                })}
                {item('Reload window', <RefreshCw size={14} />, () => location.reload())}
                {accountName && scope === 'local' && (
                  <>
                    <div role="separator" />
                    {item('Sign out', <LogOut size={14} />, () => {
                      void signOut();
                    })}
                  </>
                )}
              </>
            )}
          </AppRailMenu>
        ) : null}</RetainedOverlay>;
      })}

    </div>
  );
}
