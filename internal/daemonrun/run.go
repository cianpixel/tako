package daemonrun

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/api"
	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/daemon"
	"github.com/cianpixel/tako/internal/history"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/remote"
	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
)

type Options struct {
	ListenAddr     string
	TrustedOrigins []string
	Quiet          bool
}

// Run starts the full Tako ConPTY + HTTP/WS + SQLite daemon and blocks until shutdown.
// Used by both `tako daemon start` (CLI) and `tako-desktop.exe --daemon` (standalone desktop self-daemon).
func Run(opts Options) error {
	config.TraceStartup("daemon", "start")
	listenAddr := opts.ListenAddr
	if listenAddr == "" {
		listenAddr = "127.0.0.1:47821"
	}

	lock, err := daemon.AcquireInstanceLock()
	if err != nil {
		return err
	}
	defer lock.Release()

	paths, err := config.DefaultPaths()
	if err != nil {
		return err
	}
	db, err := storage.Open(paths.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	config.TraceStartup("daemon", "database-ready")

	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return fmt.Errorf("listen %s: %w", listenAddr, err)
	}
	defer ln.Close()

	actualAddr := ln.Addr().String()
	// On Windows, clients cannot connect to 0.0.0.0 or [::]; record loopback connect addr in daemon.json.
	clientAddr := actualAddr
	_, actualPort, _ := net.SplitHostPort(actualAddr)
	if actualPort == "" {
		actualPort = "47821"
	}
	boundAllInterfaces := false
	if host, port, err := net.SplitHostPort(actualAddr); err == nil && (host == "0.0.0.0" || host == "::" || host == "") {
		clientAddr = net.JoinHostPort("127.0.0.1", port)
		boundAllInterfaces = true
	}

	lanEnabled := db.IsLanAccessEnabled()
	authMgr, err := auth.NewManager(clientAddr, opts.TrustedOrigins)
	if err != nil {
		return err
	}
	if lanEnabled || boundAllInterfaces {
		authMgr.SetAllowLAN(true)
	}
	if err := authMgr.WriteDaemonInfo(paths.DaemonInfoPath, config.AppVersion); err != nil {
		return err
	}
	defer os.Remove(paths.DaemonInfoPath)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	events := api.NewEventBus()
	accSvc := accounts.NewService(db.SQL, paths.CodexHomesDir)
	_ = accSvc.RegisterDefaultCodexHome(ctx)
	if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
		if err := accSvc.EnableSharedCodexSessions(filepath.Join(homeDir, ".codex", "sessions")); err != nil {
			log.Printf("[codex-history] sharing deferred: %v", err)
		}
	}
	if db.IsAgentStatusHooksEnabled() {
		if hookCmd, err := accounts.EnsureCodexHookScript(paths.DataDir); err == nil && hookCmd != "" {
			accSvc.SetCodexHookCommand(hookCmd)
			accSvc.InstallCodexHooksForAll(hookCmd)
		}
		_ = accounts.InstallAntigravityHooks(paths.DataDir)
	}
	prjSvc := projects.NewService(db.SQL)
	hisSvc := history.NewService(db.SQL, accSvc, prjSvc, func(projectID, sessionID string) {
		events.Publish("history.updated", map[string]string{
			"project_id": projectID,
			"session_id": sessionID,
		})
	})
	// One bounded reconciliation worker for bursts of completing agents.
	historyReconcile := make(chan struct{}, 1)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-historyReconcile:
			}
			timer := time.NewTimer(150 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			// Fold completions observed during the debounce into the same scan.
			select {
			case <-historyReconcile:
			default:
			}
			_ = hisSvc.ScanAllCodexAccounts(ctx)
		}
	}()
	trmMgr := terminal.NewManager(db.SQL, func(evType string, payload any) {
		if info, ok := payload.(terminal.Info); ok {
			if err := db.RecordTerminalActivity(evType, info); err != nil {
				log.Printf("[activity] could not save event: %v", err)
			}
		}
		events.Publish(evType, payload)
		if evType == "terminal.turn_completed" {
			select {
			case historyReconcile <- struct{}{}:
			default:
			}
		}
	})

	trmMgr.SetHookEndpoint("http://"+clientAddr+"/api/v1/hooks/agent", authMgr.LocalToken())
	remSvc := remote.NewService(db.SQL)

	var httpSrv *http.Server
	var lanMu sync.Mutex
	lanListeners := make(map[string]net.Listener)
	lanIPSet := make(map[string]bool)

	closeAllLANLocked := func() {
		for ip, l := range lanListeners {
			_ = l.Close()
			delete(lanListeners, ip)
		}
		lanIPSet = make(map[string]bool)
	}

	applyLANListeners := func(enabled bool) bool {
		if boundAllInterfaces {
			return true
		}
		lanMu.Lock()
		defer lanMu.Unlock()

		wanted := make(map[string]bool)
		nextLANIPs := make(map[string]bool)

		// Always bind active Tailscale WireGuard interface IPs (100.64.0.0/10) so tailnet access works
		// out-of-the-box without exposing untrusted Wi-Fi interfaces when LAN access is off.
		for _, tsIP := range api.DetectTailscaleIPs() {
			wanted[tsIP] = true
		}
		if enabled {
			for _, lanIP := range api.DetectLANIPs() {
				wanted[lanIP] = true
				nextLANIPs[lanIP] = true
			}
		}
		lanIPSet = nextLANIPs

		for ip := range wanted {
			if _, exists := lanListeners[ip]; exists {
				continue
			}
			l, lerr := net.Listen("tcp", net.JoinHostPort(ip, actualPort))
			if lerr != nil {
				continue
			}
			lanListeners[ip] = l
			go func(lis net.Listener) {
				if httpSrv != nil {
					_ = httpSrv.Serve(lis)
				}
			}(l)
		}
		for ip, l := range lanListeners {
			if !wanted[ip] {
				_ = l.Close()
				delete(lanListeners, ip)
			}
		}
		if !enabled {
			return false
		}
		for ip := range nextLANIPs {
			if _, ok := lanListeners[ip]; ok {
				return true
			}
		}
		return false
	}

	isLANListening := func() bool {
		if boundAllInterfaces {
			return true
		}
		lanMu.Lock()
		defer lanMu.Unlock()
		for ip := range lanIPSet {
			if _, ok := lanListeners[ip]; ok {
				return true
			}
		}
		return false
	}

	var apiSrv *api.Server
	var shutdownOnce sync.Once
	shutdownFn := func() {
		shutdownOnce.Do(func() {
			cancel()
			if apiSrv != nil {
				apiSrv.Close()
			}
			lanMu.Lock()
			closeAllLANLocked()
			lanMu.Unlock()
			trmMgr.KillAll()
			if httpSrv != nil {
				sctx, scancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer scancel()
				_ = httpSrv.Shutdown(sctx)
			}
		})
	}

	apiSrv = api.NewServer(db, authMgr, accSvc, prjSvc, hisSvc, trmMgr, remSvc, events, shutdownFn)
	apiSrv.StartOfflineAgentNotifications(ctx)
	apiSrv.SetListenAddr(actualAddr)
	apiSrv.SetLANController(applyLANListeners, isLANListening)
	httpSrv = &http.Server{
		Handler:           apiSrv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	config.TraceStartup("daemon", "api-initialized")
	apiSrv.StartProviderProbes()
	if apiSrv.P2P != nil {
		apiSrv.P2P.Start()
	}
	if !boundAllInterfaces {
		applyLANListeners(lanEnabled)
		// Periodically reconcile Tailscale & LAN interface listeners so connecting/disconnecting
		// Tailscale VPN or switching Wi-Fi binds new IPs automatically without daemon restart.
		go func() {
			ticker := time.NewTicker(10 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					applyLANListeners(db.IsLanAccessEnabled())
				}
			}
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		if !opts.Quiet {
			fmt.Println("\nShutting down Tako daemon...")
		}
		shutdownFn()
	}()

	if !opts.Quiet {
		fmt.Printf("Tako daemon v%s listening on http://%s\n", config.AppVersion, actualAddr)
		fmt.Printf("Run 'tako --print-url' in another terminal for a login URL.\n")
	}
	// Let initial project/terminal requests use the disk before history reconciliation.
	go func() {
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		go func() {
			// Only newly registered/unverified accounts need the initial CLI check.
			if accs, err := accSvc.List("codex"); err == nil {
				for _, acc := range accs {
					if acc.Status == "unknown" {
						if checked, err := accSvc.CheckStatus(ctx, acc.ID); err == nil {
							events.Publish("account.changed", checked)
						}
					}
				}
			}
		}()
		if err := accSvc.MigrateAntigravityAccounts(ctx); err != nil {
			log.Printf("[antigravity] account migration requires attention: %v", err)
		}
		go accSvc.WatchAntigravityLogins(ctx, func() { events.Publish("account.changed", nil) })
		_ = hisSvc.StartWatcher(ctx)
	}()
	config.TraceStartup("daemon", "http-serving")
	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}
