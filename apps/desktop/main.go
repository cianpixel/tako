package main

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/daemonrun"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	wailsRuntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed all:frontend
var assets embed.FS

type daemonInfo struct {
	PID        int    `json:"pid"`
	Addr       string `json:"addr"`
	Version    string `json:"version"`
	LocalToken string `json:"local_token"`
}

// App is the thin Wails desktop wrapper.
// It NEVER owns the Go daemon lifecycle: closing the Wails window leaves the daemon and all PTYs running.
type App struct {
	ctx       context.Context
	tray      *windowsTray
	forceQuit atomic.Bool
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.tray = startWindowsTray(a.showWindow, a.handleNotificationClick, a.quitAll)
}

func (a *App) handleNotificationClick(notificationID string) {
	a.showWindow()
	if a.ctx == nil || notificationID == "" {
		return
	}
	payload, err := json.Marshal(map[string]string{"id": notificationID})
	if err != nil {
		return
	}
	js := fmt.Sprintf("window.dispatchEvent(new CustomEvent('tako:native-notification-click', { detail: %s }));", string(payload))
	wailsRuntime.WindowExecJS(a.ctx, js)
}

func (a *App) domReady(ctx context.Context) {
	wailsRuntime.WindowShow(ctx)
	wailsRuntime.WindowUnminimise(ctx)
	wailsRuntime.OnFileDrop(ctx, func(x, y int, paths []string) {
		if len(paths) == 0 {
			return
		}
		payload := map[string]any{
			"x":     x,
			"y":     y,
			"paths": paths,
		}
		wailsRuntime.EventsEmit(ctx, "tako:native-file-drop", payload)
		if b, err := json.Marshal(payload); err == nil {
			js := fmt.Sprintf("window.dispatchEvent(new CustomEvent('tako:native-file-drop', { detail: %s }));", string(b))
			wailsRuntime.WindowExecJS(ctx, js)
		}
	})
}

func (a *App) showWindow() {
	if a.ctx == nil {
		return
	}
	wailsRuntime.WindowShow(a.ctx)
	wailsRuntime.WindowUnminimise(a.ctx)
	wailsRuntime.WindowSetAlwaysOnTop(a.ctx, true)
	wailsRuntime.WindowSetAlwaysOnTop(a.ctx, false)
}

func (a *App) quitAll() {
	a.forceQuit.Store(true)
	stopRunningDaemon()
	if a.tray != nil {
		a.tray.Close()
	}
	if a.ctx != nil {
		wailsRuntime.Quit(a.ctx)
	}
}

func (a *App) beforeClose(ctx context.Context) (prevent bool) {
	if a.forceQuit.Load() {
		return false
	}
	if readCloseWindowBehavior() == "quit" {
		stopRunningDaemon()
		if a.tray != nil {
			a.tray.Close()
		}
		return false
	}
	wailsRuntime.WindowHide(ctx)
	return true
}

func (a *App) shutdown(ctx context.Context) {
	if a.tray != nil {
		a.tray.Close()
	}
}

// PickFolder opens a native Windows directory dialog.
func (a *App) PickFolder() (string, error) {
	return wailsRuntime.OpenDirectoryDialog(a.ctx, wailsRuntime.OpenDialogOptions{
		Title: "Select Workspace / Project Folder",
	})
}

// ShowNotification displays a native Windows Notification Center toast via the system tray icon.
func (a *App) ShowNotification(title, body string, silent bool, notificationID string) {
	if a.tray != nil {
		a.tray.ShowNotification(title, body, silent, notificationID)
	}
}

// EnsureDaemonAndBootstrapURL ensures the standalone Tako Go daemon is running,
// obtains a one-time bootstrap code using daemon.json, and returns the authenticated UI URL.
func (a *App) EnsureDaemonAndBootstrapURL() (string, error) {
	info, err := readDaemonInfo()
	if err != nil || !isDaemonHealthy(info) {
		if err := startDetachedDaemon(); err != nil {
			return "", err
		}
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			time.Sleep(250 * time.Millisecond)
			if inf, rerr := readDaemonInfo(); rerr == nil && isDaemonHealthy(inf) {
				info = inf
				break
			}
		}
	}
	if info == nil || !isDaemonHealthy(info) {
		return "", fmt.Errorf("Tako daemon did not become ready in time")
	}

	// If Vite Dev Server (http://127.0.0.1:5173) is running (or starting up within 5s),
	// connect the native desktop window directly to Vite HMR unless TAKO_NO_DEV=1 is set!
	if os.Getenv("TAKO_NO_DEV") != "1" {
		if isViteDevServerRunning(800 * time.Millisecond) {
			return "http://127.0.0.1:5173/", nil
		}
	}

	req, _ := http.NewRequest("POST", "http://"+info.Addr+"/api/v1/auth/bootstrap-code", nil)
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("bootstrap failed: HTTP %d %s", resp.StatusCode, string(b))
	}
	var out struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(b, &out); err != nil || out.Code == "" {
		return "", fmt.Errorf("invalid bootstrap response")
	}
	return fmt.Sprintf("http://%s/auth/bootstrap?code=%s", info.Addr, out.Code), nil
}

func readDaemonInfo() (*daemonInfo, error) {
	paths, err := config.DefaultPaths()
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(paths.DaemonInfoPath)
	if err != nil {
		return nil, err
	}
	var info daemonInfo
	if err := json.Unmarshal(b, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

func isDaemonHealthy(info *daemonInfo) bool {
	if info == nil || info.Addr == "" || info.LocalToken == "" {
		return false
	}
	req, _ := http.NewRequest("GET", "http://"+info.Addr+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 1200 * time.Millisecond}).Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func stopRunningDaemon() {
	info, err := readDaemonInfo()
	if err != nil || info == nil || info.Addr == "" || info.LocalToken == "" {
		return
	}
	req, err := http.NewRequest("POST", "http://"+info.Addr+"/api/v1/daemon/stop", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 2 * time.Second}).Do(req)
	if err == nil && resp != nil {
		resp.Body.Close()
	}
}

func readCloseWindowBehavior() string {
	info, err := readDaemonInfo()
	if err != nil || info == nil || info.Addr == "" || info.LocalToken == "" {
		return "tray"
	}
	req, err := http.NewRequest("GET", "http://"+info.Addr+"/api/v1/settings", nil)
	if err != nil {
		return "tray"
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 1200 * time.Millisecond}).Do(req)
	if err != nil {
		return "tray"
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "tray"
	}
	var body struct {
		Items map[string]json.RawMessage `json:"items"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil {
		return "tray"
	}
	raw, ok := body.Items["app_settings"]
	if !ok || len(raw) == 0 {
		return "tray"
	}
	var parsed struct {
		CloseWindowBehavior string `json:"closeWindowBehavior"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "tray"
	}
	if parsed.CloseWindowBehavior == "quit" {
		return "quit"
	}
	return "tray"
}

func isViteDevServerRunning(wait time.Duration) bool {
	deadline := time.Now().Add(wait)
	for {
		resp, err := (&http.Client{Timeout: 350 * time.Millisecond}).Get("http://127.0.0.1:5173/")
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return true
			}
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func startDetachedDaemon() error {
	exePath, err := os.Executable()
	if err != nil || exePath == "" {
		return fmt.Errorf("failed to resolve executable path: %w", err)
	}
	// Self-spawn in detached headless daemon mode so tako-desktop.exe runs 100% standalone
	// without requiring a separate tako.exe binary next to it, while still keeping PTYs alive
	// when the desktop window is closed.
	cmd := exec.Command(exePath, "--daemon")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x00000008 | 0x08000000, // DETACHED_PROCESS | CREATE_NO_WINDOW
	}
	return cmd.Start()
}

func isFlagPresent(args []string, flagName string) bool {
	for _, a := range args {
		if a == flagName {
			return true
		}
	}
	return false
}

func main() {
	if isFlagPresent(os.Args[1:], "--uninstall-remove-agent-hooks") || (len(os.Args) >= 2 && os.Args[1] == "uninstall-hooks") {
		_ = daemonrun.RunUninstallHooks()
		return
	}
	if isFlagPresent(os.Args[1:], "--hook") || (len(os.Args) >= 2 && os.Args[1] == "hook") {
		_ = daemonrun.RunHook()
		return
	}
	if len(os.Args) >= 2 && (os.Args[1] == "notify-click" || os.Args[1] == "--notify-click") {
		_ = daemonrun.RunNotifyClick(os.Args[2:])
		return
	}
	if isFlagPresent(os.Args[1:], "--daemon") {
		if err := daemonrun.Run(daemonrun.Options{
			ListenAddr:     "127.0.0.1:47821",
			TrustedOrigins: []string{"*.ts.net"},
			Quiet:          true,
		}); err != nil {
			os.Exit(1)
		}
		return
	}

	// DWMWA_COLOR_DEFAULT (0xFFFFFFFF) tells Windows 11 DWM to draw its exact native
	// 1px translucent dark window border in both focused and unfocused states.
	const dwmColorDefault int32 = -1

	app := &App{}
	err := wails.Run(&options.App{
		Title:            "Tako — Terminal-first AI Workspace",
		Width:            1440,
		Height:           900,
		MinWidth:         880,
		MinHeight:        540,
		BackgroundColour: &options.RGBA{R: 10, G: 10, B: 10, A: 255},
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		Windows: &windows.Options{
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
			Theme:                windows.Dark,
			CustomTheme: &windows.ThemeSettings{
				DarkModeTitleBar:           windows.RGB(23, 23, 23),
				DarkModeTitleBarInactive:   windows.RGB(23, 23, 23),
				DarkModeTitleText:          windows.RGB(240, 240, 240),
				DarkModeTitleTextInactive:  windows.RGB(172, 172, 172),
				DarkModeBorder:             dwmColorDefault,
				DarkModeBorderInactive:     dwmColorDefault,
				LightModeTitleBar:          windows.RGB(23, 23, 23),
				LightModeTitleBarInactive:  windows.RGB(23, 23, 23),
				LightModeTitleText:         windows.RGB(240, 240, 240),
				LightModeTitleTextInactive: windows.RGB(172, 172, 172),
				LightModeBorder:            dwmColorDefault,
				LightModeBorderInactive:    dwmColorDefault,
			},
		},
		OnStartup:     app.startup,
		OnDomReady:    app.domReady,
		OnBeforeClose: app.beforeClose,
		OnShutdown:    app.shutdown,
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "com.tako.desktop.single-instance",
			OnSecondInstanceLaunch: func(_ options.SecondInstanceData) {
				if app.ctx == nil {
					return
				}
				wailsRuntime.WindowUnminimise(app.ctx)
				wailsRuntime.WindowShow(app.ctx)
				wailsRuntime.WindowSetAlwaysOnTop(app.ctx, true)
				wailsRuntime.WindowSetAlwaysOnTop(app.ctx, false)
			},
		},
		DragAndDrop: &options.DragAndDrop{
			EnableFileDrop:     true,
			DisableWebViewDrop: false,
			CSSDropProperty:    "--wails-drop-target",
			CSSDropValue:       "drop",
		},
		BindingsAllowedOrigins: "http://127.0.0.1:47821,http://localhost:47821,http://127.0.0.1:5173,http://localhost:5173",
		Debug: options.Debug{
			OpenInspectorOnStartup: false,
		},
		Bind: []any{
			app,
		},
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "wails error: %v\n", err)
		os.Exit(1)
	}
}
