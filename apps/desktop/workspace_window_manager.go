package main

import (
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

type workspaceWindowInfo struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func (a *App) listWorkspaceWindows() []workspaceWindowInfo {
	a.windowsMu.Lock()
	defer a.windowsMu.Unlock()
	result := []workspaceWindowInfo{{ID: "main", Title: "Tako"}}
	for id := range a.workspaceWindows {
		result = append(result, workspaceWindowInfo{ID: id, Title: "Workspace " + id[:8]})
	}
	return result
}

func validTransferID(value string) bool {
	_, err := uuid.Parse(value)
	return err == nil && len(value) == 36
}

func (a *App) newWorkspaceWindow(transferID string) (string, error) {
	if !validTransferID(transferID) {
		return "", fmt.Errorf("invalid transfer ID")
	}
	a.windowsMu.Lock()
	if len(a.workspaceWindows) >= 24 {
		a.windowsMu.Unlock()
		return "", fmt.Errorf("close a workspace window before opening another")
	}
	base := a.workspaceURL
	if a.workspaceWindows == nil {
		a.workspaceWindows = map[string]*application.WebviewWindow{}
	}
	a.windowsMu.Unlock()
	if nativeOrigin(base) == "" {
		return "", fmt.Errorf("workspace is not ready")
	}
	id := uuid.NewString()
	target, _ := url.Parse(base)
	query := target.Query()
	query.Set("window", id)
	query.Set("transfer", transferID)
	target.RawQuery = query.Encode()
	window := a.app.Window.NewWithOptions(application.WebviewWindowOptions{Name: "workspace:" + id, Title: "Tako — Workspace", Width: 1200, Height: 820, MinWidth: 640, MinHeight: 400, Hidden: true, BackgroundColour: application.NewRGB(42, 42, 42), EnableFileDrop: true, DevToolsEnabled: os.Getenv("TAKO_DEVTOOLS") == "1", Windows: application.WindowsWindow{Theme: application.Dark}})
	a.windowsMu.Lock()
	a.workspaceWindows[id] = window
	a.windowsMu.Unlock()
	window.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		a.windowsMu.Lock()
		delete(a.workspaceWindows, id)
		a.windowsMu.Unlock()
	})
	window.SetURL(desktopTarget(target.String(), a.bridgeToken))
	if os.Getenv("TAKO_BACKGROUND_LAUNCH") != "1" && os.Getenv("ORCA_BACKGROUND_LAUNCH") != "1" {
		window.Show()
	}
	return id, nil
}

func validateBrowserURL(value string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil {
		return "", fmt.Errorf("invalid browser URL")
	}
	u.Host = strings.ToLower(u.Host)
	if len(value) > 4096 || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || nativeOrigin(u.String()) != "" {
		return "", fmt.Errorf("enter an HTTP or HTTPS address outside the privileged Tako UI")
	}
	return u.String(), nil
}

func (a *App) openBrowserWindow(value string) (string, error) {
	target, err := validateBrowserURL(value)
	if err != nil {
		return "", err
	}
	id := uuid.NewString()
	window := a.app.Window.NewWithOptions(application.WebviewWindowOptions{Name: "browser:" + id, Title: "Browser — " + target, URL: target, Width: 1200, Height: 820, MinWidth: 480, MinHeight: 320, Hidden: os.Getenv("TAKO_BACKGROUND_LAUNCH") == "1" || os.Getenv("ORCA_BACKGROUND_LAUNCH") == "1", BackgroundColour: application.NewRGB(23, 23, 23), Windows: application.WindowsWindow{Theme: application.Dark}})
	_ = window
	return id, nil
}
