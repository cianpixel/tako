import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Laptop,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Trash2,
  UserRound,
  Wifi,
  X,
} from 'lucide-react';
import { HubPortalDialog } from './HubPortalDialog';
import { TakoLogo } from './TakoLogo';
import type { HubHostInfo, HubUser, HubPublicConfig } from '../p2p/hubStore';
import './hubPortal.css';

type Page = 'computers' | 'pair' | 'settings';
interface Props {
  user: HubUser | null;
  isAdmin: boolean;
  hosts: HubHostInfo[];
  config: HubPublicConfig | null;
  loading: boolean;
  refreshing: boolean;
  connectingHostId?: string;
  justPairedHostId: string | null;
  hasCustomTurn: boolean;
  banner: { tone: 'ok' | 'err'; text: string } | null;
  onDismissBanner: () => void;
  onRefresh: () => void;
  onConnect: (host: HubHostInfo) => void;
  onRename: (host: HubHostInfo, event: React.MouseEvent) => void;
  onRemove: (host: HubHostInfo, event: React.MouseEvent) => void;
  onLogin: () => void;
  onLogout: () => void;
  onAccount: () => void;
  onNetwork: () => void;
  onRelay: () => void;
  children?: React.ReactNode;
}

function lastSeen(time: number) {
  if (!time) return 'Not seen yet';
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return minutes < 1
    ? 'Seen just now'
    : minutes < 60
      ? `Seen ${minutes}m ago`
      : minutes < 1440
        ? `Seen ${Math.floor(minutes / 60)}h ago`
        : `Seen ${Math.floor(minutes / 1440)}d ago`;
}

export function HubPortalLayout(props: Props) {
  const [page, setPage] = useState<Page>('computers');
  const [search, setSearch] = useState('');
  const workspaceRef = useRef<HTMLDivElement>(null);
  const navigate = (next: Page) => {
    setPage(next);
    workspaceRef.current?.scrollTo({ top: 0 });
  };
  const online = props.hosts.filter((host) => host.online).length;
  const filtered = props.hosts.filter((host) =>
    `${host.name} ${host.hostname} ${host.os}`.toLowerCase().includes(search.toLowerCase().trim()),
  );
  const [actionHost, setActionHost] = useState<HubHostInfo | null>(null);
  const title = page === 'computers' ? 'Feed' : page === 'pair' ? 'Pair a computer' : 'Settings';
  return (
    <div className="hub-shell">
      <div
        className="hub-workspace"
        ref={workspaceRef}
        onScroll={(event) => {
          event.currentTarget.style.setProperty(
            '--hub-title-opacity',
            String(Math.min(1, Math.max(0, (event.currentTarget.scrollTop - 12) / 24))),
          );
        }}
      >
        <header className="hub-topbar">
          <div className="hub-navbar-content">
            {page !== 'computers' ? (
              <button
                className="hub-nav-back"
                aria-label="Back to Feed"
                onClick={() => navigate('computers')}
              >
                <ArrowLeft size={20} />
                <span>Feed</span>
              </button>
            ) : (
              <span className="hub-navbar-spacer" />
            )}
            <span className="hub-navbar-title">{title}</span>
            <div className="hub-navbar-trailing">
              {page === 'computers' && (
                <>
                  <button
                    className="hub-icon-button"
                    onClick={props.onRefresh}
                    disabled={props.refreshing}
                    aria-label="Refresh computers"
                  >
                    <RefreshCw size={20} className={props.refreshing ? 'animate-spin' : ''} />
                  </button>
                  <button
                    className="hub-icon-button"
                    aria-label="Settings"
                    onClick={() => navigate('settings')}
                  >
                    <Settings size={22} />
                  </button>
                </>
              )}
            </div>
          </div>
        </header>
        <main className="hub-main">
          {props.banner && (
            <div
              role={props.banner.tone === 'err' ? 'alert' : 'status'}
              className={`hub-banner ${props.banner.tone === 'err' ? 'is-error' : ''}`}
            >
              <span>{props.banner.text}</span>
              <button
                className="hub-icon-button"
                aria-label="Dismiss message"
                onClick={props.onDismissBanner}
              >
                <X size={16} />
              </button>
            </div>
          )}
          <div className="hub-flow">{props.children}</div>
          {page === 'computers' && (
            <>
              <div className="hub-page-heading">
                <h1>Feed</h1>
              </div>
              {props.hosts.length > 6 && (
                <div className="hub-list-toolbar">
                  <label className="hub-search">
                    <Search size={18} />
                    <input
                      aria-label="Search computers"
                      placeholder="Search"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    {search && (
                      <button
                        className="hub-icon-button"
                        aria-label="Clear search"
                        onClick={() => setSearch('')}
                      >
                        <X size={15} />
                      </button>
                    )}
                  </label>
                </div>
              )}
              {!props.loading && props.hosts.length > 0 && (
                <div className="hub-section-heading">
                  <h2>Computers</h2>
                  <span>{online} online</span>
                </div>
              )}
              {props.loading ? (
                <div className="hub-empty" role="status">
                  <Loader2 size={25} className="animate-spin" />
                  <h2>Finding your computers</h2>
                  <p>Checking availability…</p>
                </div>
              ) : props.hosts.length === 0 ? (
                <div className="hub-empty">
                  <Laptop size={48} strokeWidth={1.3} />
                  <h2>Connect your computer</h2>
                  <p>
                    Open Tako on your computer, then
                    <br />
                    Settings ? Remote ? Tako Hub.
                  </p>
                  <button className="hub-button hub-primary" onClick={() => navigate('pair')}>
                    <QrCode size={19} />
                    Pair a computer
                  </button>
                  {!props.user && (
                    <button className="hub-button" onClick={props.onLogin}>
                      <LogIn size={18} />
                      Sign in
                    </button>
                  )}
                </div>
              ) : filtered.length === 0 ? (
                <div className="hub-empty">
                  <Search size={25} />
                  <h2>No matching computers</h2>
                  <p>Try a different name or clear your search.</p>
                  <button className="hub-button" onClick={() => setSearch('')}>
                    Clear search
                  </button>
                </div>
              ) : (
                <div className="hub-host-list">
                  {filtered.map((host) => {
                    const connecting = props.connectingHostId === host.id;
                    return (
                      <article
                        key={host.id}
                        className={`hub-host ${!host.online ? 'is-offline' : ''} ${connecting ? 'is-connecting' : ''}`}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setActionHost(host);
                        }}
                      >
                        <button
                          className="hub-host-open"
                          disabled={!host.online || Boolean(props.connectingHostId)}
                          onClick={() => props.onConnect(host)}
                          aria-label={`Open ${host.name}`}
                        >
                          <span className="hub-status-slot">
                            {connecting ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <span
                                className={`hub-status-dot ${host.online ? 'is-online' : ''}`}
                              />
                            )}
                          </span>
                          <span className="hub-host-info">
                            <span className="hub-host-name">{host.name}</span>
                            <span className="hub-host-subtitle">
                              {connecting
                                ? 'Connecting?'
                                : host.online
                                  ? `${host.active_terminals} active terminal${host.active_terminals === 1 ? '' : 's'}`
                                  : `Offline · ${lastSeen(host.last_seen_at).replace('Seen ', '')}`}
                            </span>
                          </span>
                        </button>
                        <button
                          className="hub-icon-button hub-host-options"
                          aria-label={`Actions for ${host.name}`}
                          onClick={() => setActionHost(host)}
                        >
                          <ChevronRight size={15} strokeWidth={2.2} />
                        </button>
                      </article>
                    );
                  })}
                  <button className="hub-pair-row" onClick={() => navigate('pair')}>
                    <span className="hub-status-slot">
                      <Plus size={18} />
                    </span>
                    <span>Pair a computer</span>
                  </button>
                </div>
              )}
            </>
          )}

          {page === 'pair' && (
            <>
              <div className="hub-page-heading">
                <div>
                  <h1>Pair a computer</h1>
                </div>
              </div>
              <section className="hub-pair-panel">
                <div className="hub-pair-heading">
                  <span className="hub-setting-icon">
                    <QrCode size={23} />
                  </span>
                  <div>
                    <h2>Pair with your phone</h2>
                    <p>No account needed.</p>
                  </div>
                </div>
                <ol className="hub-steps">
                  <li>
                    <span>1</span>
                    <div>
                      <h3>Open Tako on your computer</h3>
                      <p>
                        Go to <strong>Settings → Remote → Tako Hub</strong>.
                      </p>
                    </div>
                  </li>
                  <li>
                    <span>2</span>
                    <div>
                      <h3>Show your pairing code</h3>
                      <p>
                        Choose <strong>Show P2P QR Code</strong> in the Remote panel.
                      </p>
                    </div>
                  </li>
                  <li>
                    <span>3</span>
                    <div>
                      <h3>Scan and connect</h3>
                      <p>
                        Scan the QR code with your phone camera. Your computer will appear here.
                      </p>
                    </div>
                  </li>
                </ol>
                <div className="hub-pair-note">
                  <ShieldCheck size={16} />
                  <span>Only devices you pair can access your workspace.</span>
                </div>
              </section>
              <section className="hub-alternative">
                <span className="hub-setting-icon">
                  <UserRound size={20} />
                </span>
                <div>
                  <h2>
                    {props.user ? 'Link through your Hub account' : 'Already have a Hub account?'}
                  </h2>
                  <p>
                    {props.user
                      ? 'Sign in to the same Hub in Tako’s Remote settings, then approve the link from this browser.'
                      : 'Sign in to see computers linked to your account.'}
                  </p>
                </div>
                {!props.user && (
                  <button className="hub-button" onClick={props.onLogin}>
                    Sign in
                    <ArrowUpRight size={14} />
                  </button>
                )}
              </section>
            </>
          )}

          {page === 'settings' && (
            <>
              <div className="hub-page-heading">
                <div>
                  <h1>Settings</h1>
                </div>
              </div>
              <section className="hub-settings-section">
                <h2>Account</h2>
                <div className="hub-setting-group">
                  <button
                    className="hub-setting-row"
                    title="Manage Hub Account"
                    onClick={props.user ? props.onAccount : props.onLogin}
                  >
                    <span className="hub-setting-icon">
                      <UserRound size={20} />
                    </span>
                    <span>
                      <strong>{props.user?.username || 'Sign in to Tako Hub'}</strong>
                      <small>
                        {props.user
                          ? 'Manage your username and password'
                          : 'Access computers linked to your account'}
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                  {props.user && (
                    <button className="hub-setting-row" onClick={props.onLogout}>
                      <span className="hub-setting-icon">
                        <LogOut size={19} />
                      </span>
                      <span>
                        <strong>Sign out</strong>
                        <small>QR-paired computers stay on this device</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  )}
                </div>
              </section>
              <section className="hub-settings-section">
                <h2>Connection</h2>
                <div className="hub-setting-group">
                  {props.isAdmin && (
                    <button
                      className="hub-setting-row"
                      aria-label="Manage Hub relay settings"
                      onClick={props.onRelay}
                    >
                      <span className="hub-setting-icon">
                        <Server size={20} />
                      </span>
                      <span>
                        <strong>
                          Hub relay <span className="hub-inline-label">Admin</span>
                        </strong>
                        <small>Fallback, output batching and delivery limits</small>
                      </span>
                      <span className="hub-setting-value">
                        {props.config?.relay_settings?.enabled === false ? 'Off' : 'Automatic'}
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  )}
                  <button className="hub-setting-row" onClick={props.onNetwork}>
                    <span className="hub-setting-icon">
                      <Wifi size={20} />
                    </span>
                    <span>
                      <strong>Advanced network settings</strong>
                      <small>Optional TURN / STUN server for this browser</small>
                    </span>
                    <span className="hub-setting-value">
                      {props.hasCustomTurn ? 'Custom' : 'Default'}
                    </span>
                    <ChevronRight size={16} />
                  </button>
                </div>
                <p className="hub-settings-hint">
                  Tako tries a direct connection first, then uses encrypted relay if available.
                </p>
              </section>
              <section className="hub-settings-section">
                <h2>About</h2>
                <div className="hub-about">
                  <TakoLogo className="size-9" />
                  <div>
                    <strong>Tako Hub</strong>
                    <p>Your terminal-first workspace, everywhere.</p>
                  </div>
                  {props.config?.version && (
                    <span className="hub-version">v{props.config.version}</span>
                  )}
                </div>
              </section>
            </>
          )}
        </main>
      </div>
      {actionHost && (
        <HubPortalDialog
          variant="actions"
          title={actionHost.name}
          description={`${actionHost.os === 'darwin' ? 'macOS' : actionHost.os === 'windows' ? 'Windows' : actionHost.os} · ${actionHost.online ? 'Online' : 'Offline'}`}
          onClose={() => setActionHost(null)}
          onSubmit={(event) => event.preventDefault()}
          footer={
            <button type="button" className="hub-button" onClick={() => setActionHost(null)}>
              Done
            </button>
          }
        >
          <div className="hub-setting-group">
            {props.user && actionHost.access_via?.includes('account') && (
              <button
                type="button"
                className="hub-setting-row"
                onClick={(event) => {
                  setActionHost(null);
                  props.onRename(actionHost, event);
                }}
              >
                <Pencil size={18} />
                <span>
                  <strong>Rename computer</strong>
                </span>
              </button>
            )}
            <button
              type="button"
              className="hub-setting-row hub-danger-hover"
              onClick={(event) => {
                setActionHost(null);
                props.onRemove(actionHost, event);
              }}
            >
              <Trash2 size={18} />
              <span>
                <strong>Remove computer</strong>
              </span>
            </button>
          </div>
        </HubPortalDialog>
      )}
    </div>
  );
}
