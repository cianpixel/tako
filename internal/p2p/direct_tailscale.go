package p2p

import (
	"context"
	"encoding/json"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

// Only inspect existing Serve configuration. Never enable Serve or modify it.
// IP routes are published immediately; discovery does not gate their grants.
func (d *directRouteServer) discoverTailscaleHTTPS(target string) {
	binary, err := exec.LookPath("tailscale")
	if err != nil {
		binary = filepath.Join(os.Getenv("ProgramFiles"), "Tailscale", "tailscale.exe")
		if _, err = os.Stat(binary); err != nil {
			return
		}
	}
	ctx, cancel := context.WithTimeout(d.ctx, 750*time.Millisecond)
	defer cancel()
	raw, err := config.HideWindow(exec.CommandContext(ctx, binary, "serve", "status", "--json")).Output()
	if err != nil {
		return
	}
	routes := existingServeRoutes(raw, target)
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ctx.Err() != nil {
		return
	}
	for _, route := range routes {
		if len(d.routes) >= 8 {
			break
		}
		d.routes = append(d.routes, route)
	}
}

func existingServeRoutes(raw []byte, target string) []directRoute {
	var serve struct {
		TCP map[string]struct{ HTTPS bool }
		Web map[string]struct {
			Handlers map[string]struct{ Proxy string }
		}
		AllowFunnel map[string]bool
	}
	if json.Unmarshal(raw, &serve) != nil {
		return nil
	}
	expected, err := url.Parse(target)
	if err != nil || expected.Port() == "" {
		return nil
	}
	var routes []directRoute
	for address, web := range serve.Web {
		hostname, port, err := net.SplitHostPort(address)
		if err != nil || !strings.HasSuffix(hostname, ".ts.net") || !serve.TCP[port].HTTPS || serve.AllowFunnel[address] {
			continue
		}
		for mount, handler := range web.Handlers {
			proxy, err := url.Parse(handler.Proxy)
			if err != nil || proxy.Scheme != "http" || proxy.User != nil || proxy.RawQuery != "" || proxy.Fragment != "" || proxy.Port() != expected.Port() || (proxy.Hostname() != "127.0.0.1" && proxy.Hostname() != "localhost") || (proxy.Path != "" && proxy.Path != "/") {
				continue
			}
			if !strings.HasPrefix(mount, "/") {
				continue
			}
			host := address
			if port == "443" {
				host = hostname
			}
			routes = append(routes, directRoute{URL: "wss://" + host + strings.TrimRight(mount, "/") + "/tako-route", Kind: "tailscale"})
		}
	}
	return routes
}
