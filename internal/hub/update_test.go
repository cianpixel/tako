package hub

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

type updateTransport func(*http.Request) (*http.Response, error)

func (f updateTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHubReleaseSelection(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"tag_name":"v1.10.0","draft":false,"prerelease":false}`)
	}))
	defer server.Close()
	_, info, err := fetchHubRelease(context.Background(), server.Client(), server.URL, "1.9.9")
	if err != nil || !info.Available || info.LatestVersion != "1.10.0" {
		t.Fatalf("release: %+v %v", info, err)
	}
	_, info, err = fetchHubRelease(context.Background(), server.Client(), server.URL, "1.11.0")
	if err != nil || info.Available {
		t.Fatalf("downgrade: %+v %v", info, err)
	}
	for _, invalid := range []string{"1.0", "01.2.3", "1.2.3-beta", "1.2.+3"} {
		if _, err := hubVersion(invalid); err == nil {
			t.Fatalf("accepted %q", invalid)
		}
	}
}

func TestHubUpdateRequiresAdministrator(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	_, _, _, err = store.BootstrapDefaultAdmin("", "")
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.UpsertGitHubUser("visitor", "visitor")
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.CreateUserSession(user.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(store, Config{}).Handler()
	for _, method := range []string{"GET", "POST"} {
		for _, tc := range []struct {
			token string
			want  int
		}{{"", 401}, {token, 403}} {
			req := httptest.NewRequest(method, "/api/hub/v1/update", strings.NewReader("{}"))
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("%s expected %d got %d", method, tc.want, rec.Code)
			}
		}
	}
	req := httptest.NewRequest("GET", "/api/hub/v1/update/progress", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != 401 {
		t.Fatalf("progress requires authentication: %d", rec.Code)
	}
}

func TestUpdateProgressWriterCountsBytes(t *testing.T) {
	var got hubUpdateProgress
	w := &updateProgressWriter{total: 10, report: func(phase string, downloaded, total int64) {
		got = hubUpdateProgress{Phase: phase, Downloaded: downloaded, Total: total}
	}}
	_, _ = w.Write([]byte("abc"))
	_, _ = w.Write([]byte("defg"))
	if got.Phase != "downloading" || got.Downloaded != 7 || got.Total != 10 {
		t.Fatalf("unexpected progress: %+v", got)
	}
}

func TestHubUpdateRejectsCrossOrigin(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	name, password, _, err := store.BootstrapDefaultAdmin("", "")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := store.AuthenticatePassword(name, password)
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.CreateUserSession(admin.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "https://hub.example/api/hub/v1/update", strings.NewReader(`{"version":"1.2.3"}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://attacker.example")
	rec := httptest.NewRecorder()
	NewServer(store, Config{}).Handler().ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Fatalf("cross-origin update: %d", rec.Code)
	}
}

func TestInstallHubAssetVerifiesBeforeReplacing(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("requires Linux executable semantics")
	}
	dir := t.TempDir()
	target := filepath.Join(dir, "tako-hub")
	old := []byte("old Hub")
	if err := os.WriteFile(target, old, 0755); err != nil {
		t.Fatal(err)
	}
	binary := []byte("#!/bin/sh\necho 1.2.3\n")
	hash := sha256.Sum256(binary)
	var release hubRelease
	release.Tag = "v1.2.3"
	release.Assets = append(release.Assets, struct {
		Name   string `json:"name"`
		URL    string `json:"browser_download_url"`
		Digest string `json:"digest"`
		Size   int64  `json:"size"`
	}{Name: "Tako-1.2.3-linux-amd64-hub", URL: "https://github.com/cianpixel/tako/releases/download/v1.2.3/Tako-1.2.3-linux-amd64-hub", Digest: "sha256:" + hex.EncodeToString(hash[:]), Size: int64(len(binary))})
	payload := []byte("corrupt")
	client := &http.Client{Transport: updateTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(payload)), Header: make(http.Header)}, nil
	})}
	if err := installHubAsset(context.Background(), release, "1.2.3", target, client); err == nil {
		t.Fatal("accepted corrupt download")
	}
	got, _ := os.ReadFile(target)
	if !bytes.Equal(got, old) {
		t.Fatal("corrupt download replaced original")
	}
	payload = binary
	var observed []hubUpdateProgress
	if err := installHubAssetWithProgress(context.Background(), release, "1.2.3", target, client, func(phase string, downloaded, total int64) {
		observed = append(observed, hubUpdateProgress{Phase: phase, Downloaded: downloaded, Total: total})
	}); err != nil {
		t.Fatal(err)
	}
	if len(observed) < 2 || observed[0].Phase != "downloading" || observed[len(observed)-1] != (hubUpdateProgress{Phase: "verifying", Downloaded: int64(len(binary)), Total: int64(len(binary))}) {
		t.Fatalf("unexpected download progress: %+v", observed)
	}
	got, _ = os.ReadFile(target)
	if !bytes.Equal(got, binary) {
		t.Fatal("valid update was not installed")
	}
	release.Assets[0].URL = "https://evil.example/file"
	if _, _, _, err := hubAsset(release); err == nil {
		t.Fatal("accepted untrusted asset")
	}
}
