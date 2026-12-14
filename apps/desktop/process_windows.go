package main

import (
	"os/exec"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func configureDetachedDaemon(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x08000000}
}

func desktopWindowReady(_ *application.WebviewWindow) <-chan struct{} {
	ready := make(chan struct{})
	close(ready)
	return ready
}

func startDesktopTray(a *App) *windowsTray {
	return startWindowsTray(a.showWindow, a.handleNotificationClick, a.quitAll)
}

func showFallbackNotification(_, _ string, _ bool, _ string, _ func(string)) {}

func newDesktopBridgeToken() string         { return "" }
func desktopTarget(target, _ string) string { return target }
func validDesktopMessage(_ *App, origin *application.OriginInfo, _ *string) bool {
	return nativeOrigin(origin.Origin) == nativeOrigin(origin.TopOrigin)
}
