package main

import (
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cianpixel/tako/internal/api"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/daemonrun"
	"github.com/cianpixel/tako/internal/takocli"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type daemonInfo struct {
	PID        int    `json:"pid"`
	Addr       string `json:"addr"`
	Version    string `json:"version"`
	LocalToken string `json:"local_token"`
}

// App is the thin Wails desktop wrapper.
// It NEVER owns the Go daemon lifecycle: closing the Wails window leaves the daemon and all PTYs running.
type App struct {
	app              *application.App
	window           *application.WebviewWindow
	tray             *windowsTray
	forceQuit        atomic.Bool
	bridgeToken      string
	windowsMu        sync.Mutex
	workspaceWindows map[string]*application.WebviewWindow
	workspaceURL     string
}

func (a *App) handleNotificationClick(notificationID string) {
	a.showWindow()
	if a.window == nil || notificationID == "" {
		return
	}
	payload, _ := json.Marshal(map[string]string{"id": notificationID})
	a.window.ExecJS(fmt.Sprintf("window.dispatchEvent(new CustomEvent('tako:native-notification-click', {detail:%s}));", payload))
}
func (a *App) showWindow() {
	if a.window == nil {
		return
	}
	a.window.Show()
	a.window.UnMinimise()
	a.window.SetAlwaysOnTop(true)
	a.window.SetAlwaysOnTop(false)
	a.window.Focus()
}
func (a *App) quitAll() {
	if a.forceQuit.Swap(true) {
		return
	}
	stopRunningDaemon()
	if a.tray != nil {
		a.tray.Close()
	}
	if a.app != nil {
		a.app.Quit()
	}
}
func (a *App) PickFolder() (string, error) {
	return a.app.Dialog.OpenFile().CanChooseFiles(false).CanChooseDirectories(true).SetTitle("Select Workspace / Project Folder").AttachToWindow(a.window).PromptForSingleSelection()
}
func (a *App) ShowNotification(title, body string, silent bool, notificationID string) {
	if a.tray != nil {
		a.tray.ShowNotification(title, body, silent, notificationID)
	} else {
		showFallbackNotification(title, body, silent, notificationID, a.handleNotificationClick)
	}
}

// UI stays on the authenticated daemon origin (including real WebSockets).
// Wails 3's raw native transport avoids exposing native RPC on an HTTP port.
func nativeOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" {
		return ""
	}
	if u.Host != "127.0.0.1:47821" && u.Host != "localhost:47821" && u.Host != "127.0.0.1:5173" && u.Host != "localhost:5173" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}
func (a *App) nativeMessage(window application.Window, message string, origin *application.OriginInfo) {
	if strings.HasPrefix(window.Name(), "browser:") {
		return
	}
	if origin == nil || nativeOrigin(origin.Origin) == "" || !validDesktopMessage(a, origin, &message) || len(message) > 65536 {
		return
	}
	if !strings.HasPrefix(message, "tako:desktop:") {
		return
	}
	var request struct {
		ID     string            `json:"id"`
		Method string            `json:"method"`
		Args   []json.RawMessage `json:"args"`
	}
	if json.Unmarshal([]byte(strings.TrimPrefix(message, "tako:desktop:")), &request) != nil || len(request.ID) > 100 {
		return
	}
	go func() {
		var result any
		var err error
		switch request.Method {
		case "RevealWorkspaceFile":
			var cwd, path string
			if len(request.Args) != 2 || json.Unmarshal(request.Args[0], &cwd) != nil || json.Unmarshal(request.Args[1], &path) != nil || len(cwd) > 32768 || len(path) > 32768 {
				err = fmt.Errorf("invalid reveal path")
				break
			}
			err = api.RevealWorkspaceFile(cwd, path)
			result = map[string]bool{"ok": err == nil}
		case "NewWorkspaceWindow":
			var transferID string
			if len(request.Args) != 1 || json.Unmarshal(request.Args[0], &transferID) != nil {
				err = fmt.Errorf("invalid transfer")
				break
			}
			result, err = a.newWorkspaceWindow(transferID)
		case "ListWorkspaceWindows":
			result = a.listWorkspaceWindows()
		case "OpenBrowser":
			var target string
			if len(request.Args) != 1 || json.Unmarshal(request.Args[0], &target) != nil {
				err = fmt.Errorf("invalid URL")
				break
			}
			result, err = a.openBrowserWindow(target)
		case "DesktopSession":
			if len(request.Args) != 0 {
				err = fmt.Errorf("invalid arguments")
			} else {
				result, err = desktopSession()
			}
		case "StartupMark":
			var stage string
			if len(request.Args) != 1 || json.Unmarshal(request.Args[0], &stage) != nil {
				return
			}
			switch stage {
			case "ui-shell", "data-ready", "terminal-ready":
				config.TraceStartup("ui", stage)
			}
		case "PickFolder":
			result, err = a.PickFolder()
		case "UpdateStatus":
			result = desktopUpdate.getStatus()
		case "DownloadUpdate":
			var version string
			if len(request.Args) != 1 || json.Unmarshal(request.Args[0], &version) != nil || len(version) > 40 {
				err = fmt.Errorf("invalid version")
			} else {
				err = desktopUpdate.download(version)
			}
		case "InstallUpdate":
			err = desktopUpdate.install()
			if err == nil {
				go func() { time.Sleep(500 * time.Millisecond); a.quitAll() }()
			}
		case "OpenURL":
			var target string
			if len(request.Args) != 1 || json.Unmarshal(request.Args[0], &target) != nil {
				return
			}
			parsed, e := url.Parse(target)
			if e != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") {
				err = fmt.Errorf("unsupported link")
			} else {
				err = a.app.Browser.OpenURL(target)
			}
		case "ShowNotification":
			var title, body, id string
			var silent bool
			if len(request.Args) != 4 {
				return
			}
			if json.Unmarshal(request.Args[0], &title) != nil || json.Unmarshal(request.Args[1], &body) != nil || json.Unmarshal(request.Args[2], &silent) != nil || json.Unmarshal(request.Args[3], &id) != nil {
				return
			}
			a.ShowNotification(title, body, silent, id)
		default:
			err = fmt.Errorf("unknown desktop method")
		}
		response := map[string]any{"id": request.ID, "value": result}
		if err != nil {
			response["error"] = err.Error()
		}
		payload, _ := json.Marshal(response)
		window.ExecJS(fmt.Sprintf("window.dispatchEvent(new CustomEvent('tako:desktop-response',{detail:%s}));", payload))
	}()
}

// EnsureDaemonAndUIURL ensures the daemon is running and returns the UI origin.
// Desktop authentication is established over the native bridge after navigation.
func (a *App) EnsureDaemonAndUIURL() (string, error) {
	info, err := readDaemonInfo()
	config.TraceStartup("desktop", "bootstrap-start")
	ready := err == nil && isDaemonHealthy(info)
	if !ready {
		if err := startDetachedDaemon(); err != nil {
			return "", err
		}
		deadline := time.Now().Add(12 * time.Second)
		delay := 20 * time.Millisecond
		for time.Now().Before(deadline) {
			if inf, rerr := readDaemonInfo(); rerr == nil && isDaemonHealthy(inf) {
				info = inf
				ready = true
				break
			}
			time.Sleep(delay)
			if delay < 100*time.Millisecond {
				delay *= 2
			}
		}
	}
	if !ready {
		return "", fmt.Errorf("Tako daemon did not become ready in time")
	}

	config.TraceStartup("desktop", "daemon-ready")
	// Installed builds never wait for a development server; the dev launcher opts in.
	if os.Getenv("TAKO_DEV_UI") == "1" && os.Getenv("TAKO_NO_DEV") != "1" {
		if isViteDevServerRunning(3 * time.Second) {
			return "http://127.0.0.1:5173/", nil
		}
	}

	return "http://" + info.Addr + "/", nil
}

func desktopSession() (string, error) {
	info, err := readDaemonInfo()
	if err != nil {
		return "", err
	}
	req, err := http.NewRequest("POST", "http://"+info.Addr+"/api/v1/auth/desktop-session", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("desktop authentication failed: HTTP %d", resp.StatusCode)
	}
	var out struct {
		Session string `json:"session"`
	}
	if err := json.Unmarshal(b, &out); err != nil || out.Session == "" {
		return "", fmt.Errorf("invalid desktop authentication response")
	}
	return out.Session, nil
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
	configureDetachedDaemon(cmd)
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
	if len(os.Args) > 1 && os.Args[1] == "--tako-cli" {
		os.Args = append(os.Args[:1], os.Args[2:]...)
		takocli.Run()
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--daemon-child" {
		takocli.Run()
		return
	}
	config.TraceStartup("desktop", "process-start")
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

	a := &App{bridgeToken: newDesktopBridgeToken()}
	smoke := isFlagPresent(os.Args[1:], "--desktop-smoke")
	instanceID := "com.tako.desktop.single-instance"
	profile := ""
	if smoke {
		instanceID += ".smoke"
		profile = os.Getenv("TAKO_DESKTOP_SMOKE_PROFILE")
	}
	desktop := application.New(application.Options{
		Name: "Tako", Description: "Terminal-first AI Workspace", Icon: trayIconICO,
		Windows:           application.WindowsOptions{DisableQuitOnLastWindowClosed: true, WebviewUserDataPath: profile},
		RawMessageHandler: a.nativeMessage,
		SingleInstance:    &application.SingleInstanceOptions{UniqueID: instanceID, OnSecondInstanceLaunch: func(_ application.SecondInstanceData) { a.showWindow() }},
		OnShutdown: func() {
			if a.tray != nil {
				a.tray.Close()
			}
		},
	})
	a.app = desktop
	type bootstrapResult struct {
		target string
		err    error
	}
	targetReady := make(chan bootstrapResult, 1)
	if smoke {
		target := os.Getenv("TAKO_DESKTOP_SMOKE_URL")
		if nativeOrigin(target) == "" {
			log.Fatal("smoke URL must be an allowed loopback origin")
		}
		targetReady <- bootstrapResult{target: target}
	} else {
		go func() {
			target, err := a.EnsureDaemonAndUIURL()
			targetReady <- bootstrapResult{target: target, err: err}
		}()
	}
	windowOptions := application.WebviewWindowOptions{
		Name: "main", Title: "Tako \u2014 Terminal-first AI Workspace", Width: 1440, Height: 900, MinWidth: 880, MinHeight: 540,
		BackgroundColour: application.NewRGB(10, 10, 10), EnableFileDrop: true,
		DevToolsEnabled: os.Getenv("TAKO_DEVTOOLS") == "1",
		Windows:         application.WindowsWindow{Theme: application.Dark},
		Hidden:          smoke,
	}
	windowOptions.HTML = "<html><meta name='color-scheme' content='dark'><body style='margin:0;background:#0a0a0a;color:#acacac;font:13px system-ui;display:grid;place-items:center;height:100vh'><div role='status'>Starting Tako...</div></body></html>"
	a.window = desktop.Window.NewWithOptions(windowOptions)
	windowReady := desktopWindowReady(a.window)
	config.TraceStartup("desktop", "window-created")
	a.window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		if a.forceQuit.Load() {
			return
		}
		event.Cancel()
		if a.tray == nil || readCloseWindowBehavior() == "quit" {
			go a.quitAll()
		} else {
			a.window.Hide()
		}
	})
	a.window.OnWindowEvent(events.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		paths := event.Context().DroppedFiles()
		if len(paths) == 0 {
			return
		}
		payload, _ := json.Marshal(map[string]any{"paths": paths})
		a.window.ExecJS(fmt.Sprintf("window.dispatchEvent(new CustomEvent('tako:native-file-drop',{detail:%s}));", payload))
	})
	desktop.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
		config.TraceStartup("desktop", "application-started")
		go func() {
			result := <-targetReady
			<-windowReady
			if result.err != nil {
				a.window.SetHTML("<html><body style='background:#141416;color:#eee;font-family:system-ui'>Unable to start Tako: " + html.EscapeString(result.err.Error()) + "</body></html>")
				return
			}
			config.TraceStartup("desktop", "ui-navigate")
			a.windowsMu.Lock()
			a.workspaceURL = result.target
			a.windowsMu.Unlock()
			a.window.SetURL(desktopTarget(result.target, a.bridgeToken))
			config.TraceStartup("desktop", "ui-navigation-dispatched")
		}()
		if !smoke {
			a.tray = startDesktopTray(a)
		}
	})
	if err := desktop.Run(); err != nil {
		log.Fatal(err)
	}
}
