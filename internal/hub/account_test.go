package hub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestAccountCredentialsAndLinkedProviders(t *testing.T) {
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
	handler := NewServer(store, Config{}).Handler()
	update := func(body map[string]string) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/hub/v1/auth/password", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	if rec := update(map[string]string{"current_password": "wrong", "new_username": "renamed"}); rec.Code != 400 {
		t.Fatalf("incorrect password accepted: %d", rec.Code)
	}
	if rec := update(map[string]string{"current_password": password, "new_password": "short"}); rec.Code != 400 {
		t.Fatalf("short password accepted: %d", rec.Code)
	}
	if rec := update(map[string]string{"current_password": password, "new_username": "renamed", "new_password": "new-password-123"}); rec.Code != 200 {
		t.Fatalf("update failed: %d %s", rec.Code, rec.Body.String())
	}
	if _, err := store.AuthenticatePassword("renamed", "new-password-123"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AuthenticatePassword(name, password); err == nil {
		t.Fatal("old credentials still work")
	}
	if _, err := store.UpsertGitHubUser("github-id", "renamed"); err != nil {
		t.Fatal(err)
	}
	linked, ok := store.ValidateUserSession(token)
	if !ok || linked.AuthProvider != "password+github" {
		t.Fatalf("linked session: %+v", linked)
	}
	if rec := update(map[string]string{"new_username": "other"}); rec.Code != 400 {
		t.Fatal("linked account did not require current password")
	}

	github, err := store.UpsertGitHubUser("github-only", "github-only")
	if err != nil {
		t.Fatal(err)
	}
	githubToken, err := store.CreateUserSession(github.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	github, ok = store.ValidateUserSession(githubToken)
	if !ok || github.AuthProvider != "github" {
		t.Fatalf("GitHub-only session: %+v", github)
	}
	github, err = store.UpdateCredentials(github.ID, "", "github-renamed", "github-pass-123")
	if err != nil || github.AuthProvider != "password+github" {
		t.Fatalf("set password: %+v %v", github, err)
	}
	github, ok = store.ValidateUserSession(githubToken)
	if !ok || github.AuthProvider != "password+github" {
		t.Fatalf("session after password setup: %+v", github)
	}
	if _, err := store.AuthenticatePassword("github-renamed", "github-pass-123"); err != nil {
		t.Fatal(err)
	}
}
