import {HubOverlayPresence} from './HubOverlayPresence';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUpRight,
  Activity,
  Bell,
  CalendarClock,
  Gauge,
  ListTodo,
  PowerOff,
  ChevronRight,
  Clipboard,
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
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { HubPortalDialog } from "./HubPortalDialog";
import { HubQRScanner } from "./HubQRScanner";
import { HOME_TAB_ICONS, type HomeTabId } from "./HubHomeIcons";
import { parseQRPairOffer, hubApi, type HubUpdateInfo, type HubUpdateProgress } from "@tako/remote/hubStore";
import { TakoLogo } from "../../../ui/src/components/TakoLogo";
import type {
  HubHostInfo,
  HubUser,
  HubPublicConfig,
} from "@tako/remote/hubStore";
import type { P2PRouteMode, P2PConnectPhase } from "@tako/remote/p2pSession";
import "./hubPortal.css";

type Page = "computers" | "pair" | "settings";
interface Props {
  user: HubUser | null;
  isAdmin: boolean;
  hubOrigin: string;
  hosts: HubHostInfo[];
  config: HubPublicConfig | null;
  loading: boolean;
  refreshing: boolean;
  connectingHostId?: string;
  justPairedHostId: string | null;
  banner: { tone: "ok" | "err"; text: string } | null;
  onDismissBanner: () => void;
  onRefresh: () => void;
  onConnect: (host: HubHostInfo) => void;
  onRename: (host: HubHostInfo, event: React.MouseEvent) => void;
  onRemove: (host: HubHostInfo, event: React.MouseEvent) => void;
  onLogin: () => void;
  onLogout: () => void;
  onAccount: () => void;
  onRelay: () => void;
  initialPairCode?: string | null;
  onPairCodeConsumed: () => void;
  onDisconnect: (host: HubHostInfo) => void;
  onDiagnostics: (host: HubHostInfo) => {
    state: string;
    error?: string;
    updatedAt?: number;
    connectionPhase?: P2PConnectPhase;
    routeMode?: P2PRouteMode;
  };
  onPair: (
    offer: import("@tako/remote/hubStore").ParsedQRPairOffer,
    signal: AbortSignal,
  ) => Promise<HubHostInfo>;
  renderCatalog: (
    tab: Exclude<HomeTabId, "feed">,
    active: boolean,
  ) => React.ReactNode;
  feedActivity?: React.ReactNode;
  agentsBadge?: number;
  children?: React.ReactNode;
}

function lastSeen(time: number) {
  if (!time) return "Not seen yet";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return minutes < 1
    ? "Seen just now"
    : minutes < 60
      ? `Seen ${minutes}m ago`
      : minutes < 1440
        ? `Seen ${Math.floor(minutes / 60)}h ago`
        : `Seen ${Math.floor(minutes / 1440)}d ago`;
}

function updateSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function HubPortalLayout(props: Props) {
  const androidUpdates = /TakoAppUpdates\/1\b/.test(navigator.userAgent);
  const androidInstall = /TakoAppInstall\/1\b/.test(navigator.userAgent);
  const [appUpdate, setAppUpdate] = useState<{status: string; installed: string; available: string; checkedAt: number; downloaded?: number; total?: number; ready?: boolean; installAllowed?: boolean; error?: string} | null>(null);
  const appUpdateAction = useCallback((action: string) => {
    if (!androidUpdates) return;
    try {
      const response = window.prompt("tako:app-update", action);
      if (response) setAppUpdate(JSON.parse(response));
    } catch { /* The native shell may be unavailable while the page is closing. */ }
  }, [androidUpdates]);
  useEffect(() => {
    if (!androidUpdates) return;
    const refresh = () => appUpdateAction("status");
    refresh();
    window.addEventListener("tako:app-update-changed", refresh);
    return () => window.removeEventListener("tako:app-update-changed", refresh);
  }, [androidUpdates, appUpdateAction]);
  const androidNotifications = /TakoNotifications\/1\b/.test(navigator.userAgent);
  const [notificationStatus, setNotificationStatus] = useState("");
  const [notificationIntro, setNotificationIntro] = useState(false);
  const notificationAction = useCallback((action: string) => {
    if (!androidNotifications) return;
    const status = window.prompt("tako:notification-settings", action) || "";
    setNotificationStatus(status);
    return status;
  }, [androidNotifications]);
  useEffect(() => {
    if (!androidNotifications) return;
    const refresh = () => notificationAction("status");
    const status = refresh();
    if (status?.startsWith("new:")) setNotificationIntro(true);
    window.addEventListener("tako:notification-settings-changed", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("tako:notification-settings-changed", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [androidNotifications, notificationAction]);
  const [update, setUpdate] = useState<HubUpdateInfo | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateMessage, setUpdateMessage] = useState("");
  const [updateProgress, setUpdateProgress] = useState<HubUpdateProgress | null>(null);
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const checkUpdate = useCallback(async (silent = false) => {
    if (!silent) { setUpdateBusy(true); setUpdateMessage(""); }
    try {
      const result = await hubApi.checkHubUpdate(props.hubOrigin);
      setUpdate(result);
      if (!silent && !result.available) setUpdateMessage("Tako Hub is up to date.");
    } catch {
      if (!silent) setUpdateMessage("Could not check for updates. Please try again.");
    } finally {
      if (!silent) setUpdateBusy(false);
    }
  }, [props.hubOrigin]);
  useEffect(() => {
    if (!props.isAdmin) { setUpdate(null); return; }
    void checkUpdate(true);
    const timer = window.setInterval(() => void checkUpdate(true), 6 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [props.isAdmin, checkUpdate]);
  const applyUpdate = async () => {
    if (!update?.available || !update.can_apply || updateBusy) return;
    setConfirmUpdate(false);
    setUpdateBusy(true);
    setUpdateProgress({ phase: "downloading", downloaded: 0, total: update.size || 0 });
    setUpdateMessage("Downloading and verifying the update…");
    let polling = true;
    const pollProgress = async () => {
      try {
        const progress = await hubApi.hubUpdateProgress(props.hubOrigin);
        if (polling && progress.phase !== "idle") setUpdateProgress(progress);
      } catch { /* The Hub can be unavailable while it restarts. */ }
    };
    const progressTimer = window.setInterval(() => void pollProgress(), 500);
    try {
      await hubApi.applyHubUpdate(props.hubOrigin, update.latest_version);
      setUpdateProgress((old) => old ? { ...old, phase: "restarting" } : null);
      setUpdateMessage("Restarting Hub…");
      for (let attempt = 0; attempt < 60; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        const cfg = await hubApi.probeConfig(props.hubOrigin);
        if (cfg?.version === update.latest_version) { window.location.reload(); return; }
      }
      setUpdateMessage("The Hub has not returned yet. Check the service logs on the server.");
    } catch (error) {
      setUpdateMessage(error instanceof Error ? error.message : "Update failed.");
    } finally { polling = false; window.clearInterval(progressTimer); setUpdateProgress(null); setUpdateBusy(false); }
  };
  const [scannerOpen, setScannerOpen] = useState<"scan" | "paste" | null>(
    props.initialPairCode ? "paste" : null,
  );
  useEffect(() => {
    if (props.initialPairCode) setScannerOpen("paste");
  }, [props.initialPairCode]);
  const closeScanner = useCallback(() => {
    setScannerOpen(null);
    props.onPairCodeConsumed();
    if (history.state?.takoPage === "scan") history.back();
  }, []);
  const openScanner = useCallback((mode: "scan" | "paste") => {
    history.pushState(
      { ...history.state, takoPage: "scan" },
      "",
      location.href,
    );
    setScannerOpen(mode);
  }, []);
  const [page, setPage] = useState<Page>("computers");
  const [tab, setTab] = useState<HomeTabId>("feed");
  const [mobileNavigation, setMobileNavigation] = useState(() => window.matchMedia("(max-width: 899px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 899px)");
    const update = () => setMobileNavigation(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [visited, setVisited] = useState<HomeTabId[]>(["feed"]);
  const scrollPositions = useRef<Record<string, number>>({});
  const selectTab = (next: HomeTabId) => {
    scrollPositions.current[tab] = workspaceRef.current?.scrollTop || 0;
    if (tab === "feed" && next !== "feed")
      window.history.pushState(
        { ...history.state, takoTab: next },
        "",
        location.href,
      );
    else if (next !== "feed")
      window.history.replaceState(
        { ...history.state, takoTab: next },
        "",
        location.href,
      );
    else if (history.state?.takoTab) window.history.back();
    setTab(next);
    setVisited((old) => (old.includes(next) ? old : [...old, next]));
  };
  useLayoutEffect(() => {
    workspaceRef.current?.scrollTo({
      top: page === "computers" ? scrollPositions.current[tab] || 0 : 0,
    });
  }, [tab, page]);
  useEffect(() => {
    const back = (event: PopStateEvent) => {
      setScannerOpen(null);
      setPage("computers");
      setTab(
        (
          ["feed", "bots", "agents", "usage", "automations"] as HomeTabId[]
        ).includes(event.state?.takoTab)
          ? event.state.takoTab
          : "feed",
      );
    };
    window.addEventListener("popstate", back);
    const feed = () => {
      setScannerOpen(null);
      setPage("computers");
      setTab("feed");
      history.replaceState({ ...history.state, takoPage: undefined, takoTab: undefined }, "", location.href);
    };
    window.addEventListener("tako:show-feed", feed);
    return () => { window.removeEventListener("popstate", back); window.removeEventListener("tako:show-feed", feed); };
  }, []);
  const [search, setSearch] = useState("");
  const workspaceRef = useRef<HTMLDivElement>(null);
  const navigate = (next: Page) => {
    if (next === "pair") {
      openScanner("scan");
      return;
    }
    if (next === "settings") {
      scrollPositions.current[tab] = workspaceRef.current?.scrollTop || 0;
      history.pushState(
        { ...history.state, takoPage: "settings" },
        "",
        location.href,
      );
    }
    if (next === "computers" && history.state?.takoPage === "settings")
      history.back();
    setPage(next);
  };
  const online = props.hosts.filter((host) => host.online).length;
  const filtered = props.hosts.filter((host) =>
    `${host.name} ${host.hostname} ${host.os}`
      .toLowerCase()
      .includes(search.toLowerCase().trim()),
  );
  const [actionHost, setActionHost] = useState<HubHostInfo | null>(null);
  const press = useRef<{
    timer?: number;
    x: number;
    y: number;
    fired: boolean;
  }>({
    x: 0,
    y: 0,
    fired: false,
  });
  useEffect(() => () => window.clearTimeout(press.current.timer), []);
  const [diagnosticHost, setDiagnosticHost] = useState<HubHostInfo | null>(
    null,
  );
  const title =
    page === "computers"
      ? tab[0].toUpperCase() + tab.slice(1)
      : page === "pair"
        ? "Pair a computer"
        : "Settings";
  return (
    <div className="hub-shell">
      <div
        className="hub-workspace"
        ref={workspaceRef}
        onScroll={(event) => {
          event.currentTarget.style.setProperty(
            "--hub-title-opacity",
            String(
              Math.min(
                1,
                Math.max(0, (event.currentTarget.scrollTop - 12) / 24),
              ),
            ),
          );
        }}
      >
        <header className="hub-topbar">
          <div className="hub-navbar-content">
            <span className="hub-navbar-spacer" />
            <span className="hub-navbar-title">{title}</span>
            <div className="hub-navbar-trailing">
              {page === "computers" && (
                <>
                  <button
                    className="hub-icon-button"
                    onClick={props.onRefresh}
                    disabled={props.refreshing}
                    aria-label="Refresh computers"
                    hidden={tab !== "feed"}
                  >
                    <RefreshCw
                      size={20}
                      className={props.refreshing ? "animate-spin" : ""}
                    />
                  </button>
                  <button
                    className="hub-icon-button hub-topbar-settings"
                    aria-label="Settings"
                    onClick={() => navigate("settings")}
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
              role={props.banner.tone === "err" ? "alert" : "status"}
              className={`hub-banner ${props.banner.tone === "err" ? "is-error" : ""}`}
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
          {props.isAdmin && update?.available && page !== "settings" && (
            <div className="hub-banner" role="status">
              <span>Tako Hub {update.latest_version} is available.</span>
              <button className="hub-button" onClick={() => navigate("settings")}>View update</button>
            </div>
          )}
          {page === "computers" && tab === "feed" && (
            <>
              <div className="hub-page-heading">
                <h1>Feed</h1>
                <p>Your computers and active work, all in one place.</p>
              </div>
              <section className="hub-mobile-catalog" aria-label="Work">
                <div className="hub-section-heading"><h2>Work</h2></div>
                <div className="hub-setting-group">
                  {(["agents", "bots"] as const).map((item) => {
                    const Icon = HOME_TAB_ICONS[item];
                    return <button type="button" key={item} className="hub-setting-row" onClick={() => selectTab(item)}>
                      <Icon size={22} color="#acacac" active={false} />
                      <span><strong>{item === "agents" ? "Agents" : "Bots"}</strong><small>{item === "agents" ? "View agent activity" : "View your bots"}</small></span>
                      {item === "agents" && !!props.agentsBadge && <span className="hub-feed-badge">{props.agentsBadge > 99 ? "99+" : props.agentsBadge}</span>}
                      <ChevronRight size={16} />
                    </button>;
                  })}
                </div>
              </section>
              <div className="hub-feed-layout">
                <div className="hub-feed-activity">{props.feedActivity}</div>
                <section className="hub-feed-computers" aria-label="Computers">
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
                            onClick={() => setSearch("")}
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
                        Settings → Remote → Tako Hub.
                      </p>
                      <button
                        className="hub-button hub-primary"
                        onClick={() => navigate("pair")}
                      >
                        <QrCode size={19} />
                        Scan code
                      </button>
                      <button
                        className="hub-button hub-empty-paste"
                        onClick={() => openScanner("paste")}
                      >
                        <Clipboard size={18} />
                        Paste code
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
                      <button
                        className="hub-button"
                        onClick={() => setSearch("")}
                      >
                        Clear search
                      </button>
                    </div>
                  ) : (
                    <div className="hub-host-list">
                      {filtered.map((host) => {
                        const connecting = props.connectingHostId === host.id;
                        const connection = props.onDiagnostics(host);
                        const ready =
                          host.online &&
                          connection.connectionPhase === "connected";
                        const checking =
                          host.online && !ready && connection.state !== "error";
                        const route =
                          connection.routeMode &&
                          {
                            lan: "LAN",
                            tailscale: "Tailscale",
                            direct: "P2P",
                            hub: "Relay",
                          }[connection.routeMode];
                        return (
                          <article
                            key={host.id}
                            className={`hub-host ${!host.online ? "is-offline" : ""} ${connecting ? "is-connecting" : ""}`}
                            onPointerDown={(event) => {
                              if (event.pointerType === "mouse") return;
                              window.clearTimeout(press.current.timer);
                              press.current = {
                                x: event.clientX,
                                y: event.clientY,
                                fired: false,
                                timer: window.setTimeout(() => {
                                  press.current.fired = true;
                                  setActionHost(host);
                                }, 450),
                              };
                            }}
                            onPointerMove={(event) => {
                              if (
                                Math.hypot(
                                  event.clientX - press.current.x,
                                  event.clientY - press.current.y,
                                ) > 10
                              )
                                window.clearTimeout(press.current.timer);
                            }}
                            onPointerUp={() =>
                              window.clearTimeout(press.current.timer)
                            }
                            onPointerCancel={() =>
                              window.clearTimeout(press.current.timer)
                            }
                            onContextMenu={(event) => {
                              event.preventDefault();
                              setActionHost(host);
                            }}
                          >
                            <button
                              className="hub-host-open"
                              disabled={
                                !host.online || Boolean(props.connectingHostId)
                              }
                              onClick={() => {
                                if (press.current.fired) {
                                  press.current.fired = false;
                                  return;
                                }
                                props.onConnect(host);
                              }}
                              aria-label={`Open ${host.name}`}
                            >
                              <span className="hub-host-device">
                                <Laptop size={19} aria-hidden="true" />
                                <span className="hub-host-indicator">
                                  {connecting || checking ? (
                                    <Loader2
                                      size={13}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <span
                                      className={`hub-status-dot ${ready ? "is-online" : ""}`}
                                    />
                                  )}
                                </span>
                              </span>
                              <span className="hub-host-info">
                                <span className="hub-host-name">
                                  {host.name}
                                </span>
                                <span className="hub-host-subtitle">
                                  {connecting
                                    ? "Connecting…"
                                    : host.online
                                      ? ready
                                        ? `${route || "Connected"} · ${host.active_terminals} active terminal${host.active_terminals === 1 ? "" : "s"}`
                                        : checking
                                          ? "Checking connection..."
                                          : "Connection unavailable"
                                      : `Offline · ${lastSeen(host.last_seen_at).replace("Seen ", "")}`}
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
                      <button
                        className="hub-pair-row"
                        onClick={() => navigate("pair")}
                      >
                        <span className="hub-status-slot">
                          <Plus size={18} />
                        </span>
                        <span>Pair a computer</span>
                      </button>
                    </div>
                  )}
                </section>
              </div>
            </>
          )}

          {visited
            .filter((value) => value !== "feed")
            .map((value) => (
              <div
                key={value}
                hidden={page !== "computers" || tab !== value}
                className="hub-tab-panel"
              >
                {props.renderCatalog(
                  value as Exclude<HomeTabId, "feed">,
                  page === "computers" && tab === value,
                )}
              </div>
            ))}
          {page === "settings" && (
            <>
              <div className="hub-page-heading">
                <div>
                  <h1>Settings</h1>
                </div>
              </div>
              {androidNotifications && <section className="hub-settings-section">
                <h2>Notifications</h2>
                <div className="hub-setting-group">
                  <button className="hub-setting-row" onClick={() => notificationAction(notificationStatus.includes(":on:") ? "disable" : "enable")}>
                    <span className="hub-setting-icon"><Bell size={20} /></span>
                    <span><strong>Agent notifications</strong><small>When an agent finishes or needs your attention while the app is open</small></span>
                    <span className="hub-setting-value">{notificationStatus.includes(":on:") ? "On" : "Off"}</span>
                  </button>
                  {notificationStatus.includes(":on:blocked") && <button className="hub-setting-row" onClick={() => notificationAction("system")}>
                    <span><strong>Allow notifications in Android settings</strong><small>Notifications are blocked by your device</small></span><ChevronRight size={16} />
                  </button>}
                </div>
              </section>}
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
                      <strong>
                        {props.user?.username || "Sign in to Tako Hub"}
                      </strong>
                      <small>
                        {props.user
                          ? "Manage your username and password"
                          : "Access computers linked to your account"}
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                  {props.user && (
                    <button
                      className="hub-setting-row"
                      onClick={props.onLogout}
                    >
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
                          Hub relay{" "}
                          <span className="hub-inline-label">Admin</span>
                        </strong>
                        <small>
                          Immediate delivery, fallback and queue limits
                        </small>
                      </span>
                      <span className="hub-setting-value">
                        {props.config?.relay_settings?.enabled === false
                          ? "Off"
                          : "Automatic"}
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  )}
                </div>
                <p className="hub-settings-hint">
                  Tako tries a direct connection first, then uses encrypted
                  relay if available.
                </p>
              </section>
              <section className="hub-settings-section">
                <h2>About</h2>
                {androidUpdates && appUpdate && <div className="hub-setting-group hub-android-updates">
                  <div className="hub-setting-row"><span><strong>Android app</strong><small>Installed version {appUpdate.installed}</small></span></div>
                  {appUpdate.available && <button className="hub-setting-row" disabled={appUpdate.status === "downloading"} onClick={() => appUpdateAction(!androidInstall ? "open" : appUpdate.ready ? "install" : "download")}><span><strong>{appUpdate.ready ? (appUpdate.installAllowed ? "Install update" : "Allow installation") : `Update Android app to ${appUpdate.available}`}</strong><small>{!androidInstall ? "Open the release to download the APK" : appUpdate.ready ? (appUpdate.installAllowed ? "Open the Android installer" : "Allow installs from Tako Hub in Android settings") : appUpdate.status === "downloading" && appUpdate.total ? `Downloading ${Math.min(100, Math.floor((appUpdate.downloaded || 0) / appUpdate.total * 100))}% · ${updateSize(appUpdate.downloaded || 0)} / ${updateSize(appUpdate.total)}` : `Download and install${appUpdate.total ? ` · ${updateSize(appUpdate.total)}` : ""}`}</small></span>{appUpdate.status === "downloading" ? <Loader2 size={18} className="animate-spin" /> : <ArrowUpRight size={18} />}</button>}
                  {androidInstall && appUpdate.status === "downloading" && !!appUpdate.total && <progress aria-label="Android update download" className="hub-android-update-progress" max={appUpdate.total} value={Math.min(appUpdate.downloaded || 0, appUpdate.total)} />}
                  {appUpdate.error && <p className="hub-settings-hint" role="alert">{appUpdate.error}</p>}
                  <button className="hub-setting-row" disabled={appUpdate.status === "checking" || appUpdate.status === "downloading"} onClick={() => appUpdateAction("check")}>
                    <span><strong>Check for updates</strong><small>{appUpdate.status === "checking" ? "Checking…" : appUpdate.status === "failed" ? "Could not check for updates" : appUpdate.status === "download_failed" ? "Download failed; tap the update to retry" : appUpdate.status === "never" ? "Never checked" : appUpdate.available ? "Update available" : "Up to date"}</small></span>
                    {appUpdate.status === "checking" ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
                  </button>
                </div>}
                {props.isAdmin && (
                  <div className="hub-setting-group hub-update-panel">
                    <div className="hub-update-content">
                      <strong>Hub updates</strong>
                      <small>{update?.available ? `Version ${update.latest_version} is available · Installed ${update.current_version}` : `Installed version ${props.config?.version || "unknown"}`}</small>
                      {update?.available && !!update.size && !updateProgress && <small>Download size: {updateSize(update.size)}</small>}
                      {update?.available && !update.can_apply && <small>{update.reason} <a href={update.release_url} target="_blank" rel="noreferrer">View release</a></small>}
                      {updateMessage && <small role="status">{updateMessage}</small>}
                      {updateProgress && updateProgress.total > 0 && (
                        <div className="hub-update-progress">
                          <div><span>{updateProgress.phase === "downloading" ? "Downloading" : updateProgress.phase === "verifying" ? "Verifying" : "Restarting"}</span><span>{Math.min(100, Math.round(updateProgress.downloaded / updateProgress.total * 100))}%</span></div>
                          <progress aria-label="Hub update download" max={updateProgress.total} value={Math.min(updateProgress.downloaded, updateProgress.total)} />
                          <small>{updateSize(updateProgress.downloaded)} / {updateSize(updateProgress.total)}</small>
                        </div>
                      )}
                    </div>
                    <div className="hub-update-actions">
                      <button type="button" className="hub-button" disabled={updateBusy} onClick={() => void checkUpdate()}>Check for updates</button>
                      {update?.available && update.can_apply && <button type="button" className="hub-button hub-primary" disabled={updateBusy} onClick={() => setConfirmUpdate(true)}>Update and restart</button>}
                    </div>
                  </div>
                )}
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
      <nav
        className={`hub-home-tabs ${page !== "computers" ? "is-subpage" : ""}`}
        aria-label="Home navigation"
      >
        <div className="hub-sidebar-brand">
          <TakoLogo className="hub-sidebar-logo" />
          <span>
            <strong>Tako Hub</strong>
            <small>Your workspace</small>
          </span>
        </div>
        <div className="hub-sidebar-label">WORKSPACE</div>
        <div className="hub-tab-list" role="tablist" aria-label="Home">
          {(
            ["feed", "bots", "agents", "usage", "automations"] as HomeTabId[]
          ).map((value) => {
            const Icon = HOME_TAB_ICONS[value];
            return (
              <button
                type="button"
                role="tab"
                aria-label={value[0].toUpperCase() + value.slice(1)}
                aria-selected={page === "computers" && (value === tab || (mobileNavigation && value === "feed" && (tab === "agents" || tab === "bots")))}
                className={`hub-tab-${value}`}
                key={value}
                onClick={() => {
                  if (page !== "computers") {
                    history.replaceState(
                      { ...history.state, takoPage: undefined, takoTab: value === "feed" ? undefined : value },
                      "",
                      location.href,
                    );
                    setPage("computers");
                    setTab(value);
                    setVisited((old) => old.includes(value) ? old : [...old, value]);
                    return;
                  }
                  selectTab(value);
                }}
              >
                <span className="hub-tab-desktop-icon"><Icon
                  size={24}
                  color={
                    page === "computers" && value === tab
                      ? "#fafafa"
                      : "#8f8f8f"
                  }
                  active={page === "computers" && value === tab}
                /></span>
                {value === "feed" && <ListTodo className="hub-tab-mobile-icon" size={24} strokeWidth={2} />}
                {value === "usage" && <Gauge className="hub-tab-mobile-icon" size={24} strokeWidth={2} />}
                {value === "automations" && <CalendarClock className="hub-tab-mobile-icon" size={24} strokeWidth={2} />}
                <span className="hub-tab-label">{value[0].toUpperCase() + value.slice(1)}</span>
                {value === "agents" && !!props.agentsBadge && (
                  <b className="hub-tab-badge">
                    {props.agentsBadge > 99 ? "99+" : props.agentsBadge}
                  </b>
                )}
              </button>
            );
          })}
          <button type="button" role="tab" aria-label="Settings" aria-selected={page === "settings"} className="hub-tab-settings" onClick={() => { if (page !== "settings") navigate("settings"); }}>
            <Settings size={24} strokeWidth={2} />
            <span className="hub-tab-label">Settings</span>
          </button>
        </div>
        <div className="hub-sidebar-footer">
          <div className="hub-sidebar-status">
            <span className={`hub-status-dot ${online ? "is-online" : ""}`} />
            {online} of {props.hosts.length} computers online
          </div>
          <button
            type="button"
            className="hub-sidebar-settings"
            onClick={() => navigate("settings")}
            aria-current={page === "settings" ? "page" : undefined}
          >
            <Settings size={19} />
            <span>Settings</span>
          </button>
        </div>
      </nav>
      {scannerOpen && (
        <HubQRScanner
          key={scannerOpen}
          onClose={closeScanner}
          initialPaste={scannerOpen === "paste" && !props.initialPairCode}
          initialCode={props.initialPairCode || undefined}
          onPaired={(host) => {
            closeScanner();
            navigate("computers");
            props.onConnect(host);
          }}
          onScan={async (value, signal) => {
            const text = value.trim();
            const url = /^[A-Za-z0-9_-]+$/.test(text)
              ? new URL("/#pair=" + text, window.location.origin)
              : new URL(text, window.location.origin);
            const offer = parseQRPairOffer(url.hash, url.origin);
            if (!offer)
              throw new Error(
                "Not a valid pairing code ? copy it from your computer and paste again.",
              );
            if (offer.hub !== window.location.origin)
              throw new Error(
                "This code belongs to a different Hub. Select this Hub address in Tako on your PC and generate a new code.",
              );
            return props.onPair(offer, signal);
          }}
        />
      )}
      <HubOverlayPresence>{notificationIntro && <HubPortalDialog
        variant="confirm"
        title="Don't miss when an agent needs you"
        description="Get notified when an agent finishes or needs your attention while Tako is open. You can change this in Settings."
        onClose={() => { notificationAction("disable"); setNotificationIntro(false); }}
        onSubmit={(event) => { event.preventDefault(); notificationAction("enable"); setNotificationIntro(false); }}
        footer={<><button type="button" className="hub-button" onClick={() => { notificationAction("disable"); setNotificationIntro(false); }}>Not now</button><button type="submit" className="hub-button hub-primary">Enable notifications</button></>}
      >{null}</HubPortalDialog>}</HubOverlayPresence>
      <HubOverlayPresence>{confirmUpdate && update && (
        <HubPortalDialog
          variant="confirm"
          title="Update Tako Hub?"
          description={`Update to version ${update.latest_version}. The Hub will restart and temporarily disconnect active sessions.`}
          onClose={() => setConfirmUpdate(false)}
          onSubmit={(event) => { event.preventDefault(); void applyUpdate(); }}
          footer={<>
            <button type="button" className="hub-button" onClick={() => setConfirmUpdate(false)}>Cancel</button>
            <button type="submit" className="hub-button hub-primary">Update and restart</button>
          </>}
        >
          {update.size ? <p className="hub-settings-hint">Download size: {updateSize(update.size)}</p> : null}
        </HubPortalDialog>
      )}</HubOverlayPresence>
      <HubOverlayPresence>{actionHost && (
        <HubPortalDialog
          variant="actions"
          title={actionHost.name}
          description={`${actionHost.os === "darwin" ? "macOS" : actionHost.os === "windows" ? "Windows" : actionHost.os} · ${actionHost.online ? "Online" : "Offline"}`}
          onClose={() => setActionHost(null)}
          onSubmit={(event) => event.preventDefault()}
          footer={
            <button
              type="button"
              className="hub-button"
              onClick={() => setActionHost(null)}
            >
              Done
            </button>
          }
        >
          <div className="hub-setting-group">
            <button
              type="button"
              className="hub-setting-row"
              disabled={!actionHost.online}
              onClick={() => {
                setActionHost(null);
                props.onConnect(actionHost);
              }}
            >
              <RefreshCw size={18} />
              <span>
                <strong>Connect</strong>
              </span>
            </button>
            {props.onDiagnostics(actionHost).state === "ready" && (
              <button
                type="button"
                className="hub-setting-row"
                onClick={() => {
                  props.onDisconnect(actionHost);
                  setActionHost(null);
                }}
              >
                <PowerOff size={18} />
                <span>
                  <strong>Disconnect</strong>
                </span>
              </button>
            )}
            <button
              type="button"
              className="hub-setting-row"
              onClick={() => {
                setActionHost(null);
                setDiagnosticHost(actionHost);
              }}
            >
              <Activity size={18} />
              <span>
                <strong>Network diagnostics</strong>
              </span>
            </button>
            {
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
                  <strong>Edit computer</strong>
                </span>
              </button>
            }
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
      )}</HubOverlayPresence>
      <HubOverlayPresence>{diagnosticHost && (
        <HubPortalDialog
          title="Network diagnostics"
          description={diagnosticHost.name}
          variant="actions"
          onClose={() => setDiagnosticHost(null)}
          onSubmit={(event) => event.preventDefault()}
        >
          <dl className="hub-diagnostics">
            <dt>Computer</dt>
            <dd>{diagnosticHost.name}</dd>
            <dt>Availability</dt>
            <dd>{diagnosticHost.online ? "Online" : "Offline"}</dd>
            <dt>Connection</dt>
            <dd>{props.onDiagnostics(diagnosticHost).state}</dd>
            <dt>Verified route</dt>
            <dd>
              {props.onDiagnostics(diagnosticHost).connectionPhase ===
              "connected"
                ? props.onDiagnostics(diagnosticHost).routeMode === "hub"
                  ? "Relay"
                  : props.onDiagnostics(diagnosticHost).routeMode === "direct"
                    ? "P2P"
                    : props.onDiagnostics(diagnosticHost).routeMode === "lan"
                      ? "LAN"
                      : "Tailscale"
                : "Not verified"}
            </dd>
            <dt>Last data received</dt>
            <dd>
              {props.onDiagnostics(diagnosticHost).updatedAt
                ? new Date(
                    props.onDiagnostics(diagnosticHost).updatedAt!,
                  ).toLocaleString()
                : "Not connected"}
            </dd>
            {props.onDiagnostics(diagnosticHost).error && (
              <>
                <dt>Error</dt>
                <dd>{props.onDiagnostics(diagnosticHost).error}</dd>
              </>
            )}
          </dl>
          <button
            type="button"
            className="hub-button"
            onClick={props.onRefresh}
          >
            Check again
          </button>
        </HubPortalDialog>
      )}</HubOverlayPresence>
    </div>
  );
}
