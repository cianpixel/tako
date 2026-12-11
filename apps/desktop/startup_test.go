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

func TestWarmStartupUsesUIWithoutBootstrapCode(t *testing.T) {
	t.Setenv("TAKO_HOME", t.TempDir())
	t.Setenv("TAKO_DEV_UI", "")
	t.Setenv("TAKO_NO_DEV", "")
	var health atomic.Int32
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
	target, err := (&App{}).EnsureDaemonAndUIURL()
	if err != nil || target != server.URL+"/" {
		t.Fatalf("target %s: %v", target, err)
	}
	if health.Load() != 1 {
		t.Fatalf("unexpected startup roundtrips: health=%d", health.Load())
	}
}

func TestDesktopSessionUsesLocalDaemonAuthentication(t *testing.T) {
	t.Setenv("TAKO_HOME", t.TempDir())
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/desktop-session" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer fixture-local-token" {
			t.Errorf("unexpected desktop session request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"session": "fixture-desktop-session"})
	}))
	defer server.Close()
	info, _ := json.Marshal(daemonInfo{Addr: strings.TrimPrefix(server.URL, "http://"), LocalToken: "fixture-local-token"})
	if err := os.WriteFile(filepath.Join(os.Getenv("TAKO_HOME"), "daemon.json"), info, 0600); err != nil {
		t.Fatal(err)
	}
	session, err := desktopSession()
	if err != nil || session != "fixture-desktop-session" {
		t.Fatalf("session=%q err=%v", session, err)
	}
}
