package daemonrun

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/tako-dev/tako/internal/accounts"
	"github.com/tako-dev/tako/internal/api"
	"github.com/tako-dev/tako/internal/auth"
	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/daemon"
	"github.com/tako-dev/tako/internal/history"
	"github.com/tako-dev/tako/internal/projects"
	"github.com/tako-dev/tako/internal/remote"
	"github.com/tako-dev/tako/internal/storage"
	"github.com/tako-dev/tako/internal/terminal"
)

type Options struct {
	ListenAddr     string
	TrustedOrigins []string
	Quiet          bool
}

// Run starts the full Tako ConPTY + HTTP/WS + SQLite daemon and blocks until shutdown.
// Used by both `tako daemon start` (CLI) and `tako-desktop.exe --daemon` (standalone desktop self-daemon).
func Run(opts Options) error {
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
	_ = accSvc.EnsureDefaultCodexHome(ctx)
	if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
		_ = accSvc.EnableSharedCodexSessions(filepath.Join(homeDir, ".codex", "sessions"))
	}
	if db.IsAgentStatusHooksEnabled() {
		if hookCmd, err := accounts.EnsureCodexHookScript(paths.DataDir); err == nil && hookCmd != "" {
			accSvc.SetCodexHookCommand(hookCmd)
			accSvc.InstallCodexHooksForAll(hookCmd)
		}
		_ = accounts.InstallAntigravityHooks(paths.DataDir)
	}
	_, _ = accSvc.SyncActiveAntigravityAccount(ctx)
	prjSvc := projects.NewService(db.SQL)
	hisSvc := history.NewService(db.SQL, accSvc, prjSvc, func(projectID, sessionID string) {
		events.Publish("history.updated", map[string]string{
			"project_id": projectID,
			"session_id": sessionID,
		})
	})
	trmMgr := terminal.NewManager(db.SQL, func(evType string, payload any) {
		events.Publish(evType, payload)
		// Immediately index newly written Codex/AGY sessions when an agent turn completes
		if evType == "terminal.activity" {
			if info, ok := payload.(terminal.Info); ok && info.ActivityState == "done" {
				go func() {
					time.Sleep(150 * time.Millisecond)
					_ = hisSvc.ScanAllCodexAccounts(ctx)
					_ = hisSvc.ScanAntigravityHistory(ctx)
				}()
			}
		}
	})
	trmMgr.SetHookEndpoint("http://"+clientAddr+"/api/v1/hooks/agent", authMgr.LocalToken())
	remSvc := remote.NewService(db.SQL)

	// Start read-only history watcher in background
	go func() {
		_ = hisSvc.StartWatcher(ctx)
	}()

	var httpSrv *http.Server
	var lanMu sync.Mutex
	lanListeners := make(map[string]net.Listener)

	closeAllLANLocked := func() {
		for ip, l := range lanListeners {
			_ = l.Close()
			delete(lanListeners, ip)
		}
	}

	applyLANListeners := func(enabled bool) bool {
		if boundAllInterfaces {
			return true
		}
		lanMu.Lock()
		defer lanMu.Unlock()
		if !enabled {
			closeAllLANLocked()
			return false
		}
		ips := api.DetectLANIPs()
		wanted := make(map[string]bool, len(ips))
		for _, ip := range ips {
			wanted[ip] = true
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
		return len(lanListeners) > 0
	}

	isLANListening := func() bool {
		if boundAllInterfaces {
			return true
		}
		lanMu.Lock()
		defer lanMu.Unlock()
		return len(lanListeners) > 0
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
	apiSrv.SetListenAddr(actualAddr)
	apiSrv.SetLANController(applyLANListeners, isLANListening)
	httpSrv = &http.Server{
		Handler:           apiSrv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	if lanEnabled && !boundAllInterfaces {
		applyLANListeners(true)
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
		fmt.Printf("Run 'tako ui' to open the terminal workspace in your browser.\n")
	}
	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}
