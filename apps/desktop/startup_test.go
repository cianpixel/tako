package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWarmBootstrapChecksHealthOnceAndDoesNotProbeVite(t *testing.T) {
	t.Setenv("TAKO_HOME", t.TempDir())
	t.Setenv("TAKO_DEV_UI", "")
	t.Setenv("TAKO_NO_DEV", "")
	var health atomic.Int32
	var bootstrap atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-local-token" {
			t.Error("missing bootstrap authentication")
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/api/v1/health":
			health.Add(1)
			w.WriteHeader(200)
		case "/api/v1/auth/bootstrap-code":
			bootstrap.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{"code": "fixture-one-time-code"})
		default:
			t.Error("unexpected startup request", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	info, _ := json.Marshal(daemonInfo{Addr: strings.TrimPrefix(server.URL, "http://"), LocalToken: "fixture-local-token"})
	if err := os.WriteFile(filepath.Join(os.Getenv("TAKO_HOME"), "daemon.json"), info, 0600); err != nil {
		t.Fatal(err)
	}
	target, err := (&App{}).EnsureDaemonAndBootstrapURL()
	if err != nil || target != server.URL+"/auth/bootstrap?code=fixture-one-time-code" {
		t.Fatalf("target %s: %v", target, err)
	}
	if health.Load() != 1 || bootstrap.Load() != 1 {
		t.Fatalf("duplicate startup roundtrips: health=%d bootstrap=%d", health.Load(), bootstrap.Load())
	}
}
