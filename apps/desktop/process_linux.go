package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"os/exec"
	"strings"
	"sync"
	"syscall"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

func configureDetachedDaemon(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

func newDesktopBridgeToken() string {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func desktopTarget(target, token string) string { return target + "#tako-desktop=" + token }

func validDesktopMessage(a *App, origin *application.OriginInfo, message *string) bool {
	parts := strings.SplitN(*message, ":", 3)
	if len(parts) != 3 || parts[0] != "tako-linux" || subtle.ConstantTimeCompare([]byte(parts[1]), []byte(a.bridgeToken)) != 1 {
		return false
	}
	*message = parts[2]
	return true
}

func desktopWindowReady(window *application.WebviewWindow) <-chan struct{} {
	ready := make(chan struct{})
	var once sync.Once
	window.OnWindowEvent(events.Linux.WindowLoadFinished, func(*application.WindowEvent) {
		once.Do(func() { close(ready) })
	})
	return ready
}
