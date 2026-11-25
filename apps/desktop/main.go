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
	"path/filepath"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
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
	ctx context.Context
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// PickFolder opens a native Windows directory dialog.
func (a *App) PickFolder() (string, error) {
	return wailsRuntime.OpenDirectoryDialog(a.ctx, wailsRuntime.OpenDialogOptions{
		Title: "Chọn thư mục Workspace / Project",
	})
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
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		h, _ := os.UserHomeDir()
		base = filepath.Join(h, "AppData", "Local")
	}
	b, err := os.ReadFile(filepath.Join(base, "tako", "daemon.json"))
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

func startDetachedDaemon() error {
	exePath, _ := os.Executable()
	dir := filepath.Dir(exePath)
	candidates := []string{
		filepath.Join(dir, "tako.exe"),
		filepath.Join(dir, "..", "..", "tako.exe"),
		"tako.exe",
	}
	var bin string
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			bin = c
			break
		}
	}
	if bin == "" {
		if p, err := exec.LookPath("tako.exe"); err == nil {
			bin = p
		} else {
			return fmt.Errorf("tako.exe not found next to tako-desktop.exe or in PATH")
		}
	}
	cmd := exec.Command(bin, "daemon", "start")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: 0x00000008 | 0x08000000, // DETACHED_PROCESS | CREATE_NO_WINDOW
	}
	return cmd.Start()
}

func main() {
	app := &App{}
	err := wails.Run(&options.App{
		Title:            "Tako — Terminal-first AI Workspace",
		Width:            1320,
		Height:           840,
		MinWidth:         800,
		MinHeight:        520,
		BackgroundColour: &options.RGBA{R: 9, G: 9, B: 11, A: 255},
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		OnStartup: app.startup,
		Bind: []any{
			app,
		},
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "wails error: %v\n", err)
		os.Exit(1)
	}
}
