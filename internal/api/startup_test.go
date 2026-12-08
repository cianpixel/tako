package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/providers"
)

func TestStartupProviderProbesDoNotBlockCapabilities(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server := &Server{probeContext: ctx, probeCancel: cancel, Events: NewEventBus(), codexProbe: providers.ProviderProbe{ID: "codex", Installed: true, CLIPath: "cached-codex"}}
	entered := make(chan string, 2)
	release := make(chan struct{})
	probe := func(id string) func(context.Context) providers.ProviderProbe {
		return func(ctx context.Context) providers.ProviderProbe {
			entered <- id
			select {
			case <-ctx.Done():
				return providers.ProviderProbe{ID: id}
			case <-release:
			}
			return providers.ProviderProbe{ID: id, Installed: true, Version: "ready"}
		}
	}
	server.startProviderProbesWith(probe("codex"), probe("antigravity"))
	for i := 0; i < 2; i++ {
		select {
		case <-entered:
		case <-time.After(time.Second):
			t.Fatal("version probes did not run concurrently")
		}
	}
	response := httptest.NewRecorder()
	server.handleCapabilities(response, httptest.NewRequest(http.MethodGet, "/api/v1/capabilities", nil))
	if response.Code != 200 {
		t.Fatal(response.Code)
	}
	codex, _ := server.providerProbes()
	if !codex.Installed || codex.CLIPath != "cached-codex" {
		t.Fatal("installation detection unavailable while versions load")
	}
	close(release)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		codex, agy := server.providerProbes()
		if codex.Version == "ready" && agy.Version == "ready" {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("background versions did not publish")
}

func BenchmarkAPIServerStartup(b *testing.B) {
	for b.Loop() {
		server := NewServer(nil, nil, nil, nil, nil, nil, nil, NewEventBus(), nil)
		server.Close()
	}
}
