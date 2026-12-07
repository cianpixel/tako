package p2p

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/storage"
)

// Serve owns only /tako-connect; never reset or replace somebody else's Serve
// root or path. Without an installed/logged-in client every other route remains
// usable. The bounded CLI calls are a convenience, not a connection dependency.
func (d *directRouteServer) configureTailscale(db *storage.DB) {
	found := false
	for _, route := range d.routes {
		if route.Kind == "tailscale" {
			found = true
		}
	}
	if !found {
		return
	}
	binary, err := exec.LookPath("tailscale")
	if err != nil {
		binary = filepath.Join(os.Getenv("ProgramFiles"), "Tailscale", "tailscale.exe")
		if _, err = os.Stat(binary); err != nil {
			return
		}
	}
	ctx, cancel := context.WithTimeout(d.ctx, 1500*time.Millisecond)
	defer cancel()
	run := func(args ...string) ([]byte, error) {
		return config.HideWindow(exec.CommandContext(ctx, binary, args...)).Output()
	}
	status, err := run("status", "--json")
	if err != nil {
		return
	}
	var state struct {
		BackendState string
		Self         struct{ DNSName string }
	}
	if json.Unmarshal(status, &state) != nil || state.BackendState != "Running" {
		return
	}
	hostname := strings.TrimSuffix(state.Self.DNSName, ".")
	if !strings.HasSuffix(hostname, ".ts.net") {
		return
	}
	current, err := run("serve", "status", "--json")
	if err != nil {
		return
	}
	var serve struct {
		TCP map[string]struct{ HTTPS bool }
		Web map[string]struct {
			Handlers map[string]struct{ Proxy string }
		}
		AllowFunnel map[string]bool
	}
	if json.Unmarshal(current, &serve) != nil {
		return
	}
	if listener, exists := serve.TCP["443"]; exists && !listener.HTTPS {
		return
	}
	for _, enabled := range serve.AllowFunnel {
		if enabled {
			return
		}
	}
	proxy := "http://127.0.0.1:" + fmt.Sprint(d.listener.Addr().(*net.TCPAddr).Port)
	previous := ""
	if raw, ok, _ := db.GetSetting("tako_direct_serve_target"); ok {
		_ = json.Unmarshal(raw, &previous)
	}
	for _, web := range serve.Web {
		for path, handler := range web.Handlers {
			if path == "/tako-connect" || path == "/tako-connect/" {
				if handler.Proxy != proxy && handler.Proxy != previous {
					return
				}
			}
		}
	}
	if _, err = run("serve", "--bg", "--https=443", "--set-path=/tako-connect", proxy); err != nil {
		return
	}
	encoded, _ := json.Marshal(proxy)
	_ = db.SetSetting("tako_direct_serve_target", encoded)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.routes = append([]directRoute{{URL: "wss://" + hostname + "/tako-connect/tako-route", Kind: "tailscale"}}, d.routes...)
}
