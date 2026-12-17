package accounts

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func codexTestAuth(token string) []byte {
	claims := base64.RawURLEncoding.EncodeToString([]byte(`{"email":"test@example.com"}`))
	return []byte(fmt.Sprintf(`{"tokens":{"access_token":%q,"id_token":%q}}`, token, "header."+claims+".signature"))
}

func TestCodexManagedImportAndRemovePreservesSourceAndHistory(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	source := filepath.Join(root, "source")
	if err = os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	auth := codexTestAuth("source-key")
	if err = os.WriteFile(filepath.Join(source, "auth.json"), auth, 0600); err != nil {
		t.Fatal(err)
	}
	acc, err := s.ImportCodexCredentials(context.Background(), "", source)
	if err != nil {
		t.Fatal(err)
	}
	if acc.HomePath == source || !acc.IsGlobalDefault {
		t.Fatal("import did not create and select an independent home")
	}
	if err = os.WriteFile(filepath.Join(acc.HomePath, "history.jsonl"), []byte("history"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(acc.HomePath, "state_5.sqlite"), []byte("history database"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(acc.HomePath, "private"), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(acc.HomePath, "private", "secret"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = db.SQL.Exec(`CREATE TRIGGER prevent_account_delete BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'blocked'); END`); err != nil {
		t.Fatal(err)
	}
	if err = s.Delete(acc.ID); err == nil {
		t.Fatal("expected database failure")
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "private", "secret")); err != nil {
		t.Fatal("failed deletion did not restore private data", err)
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "auth.json")); err != nil {
		t.Fatal("failed deletion did not restore credentials", err)
	}
	if _, err = db.SQL.Exec(`DROP TRIGGER prevent_account_delete`); err != nil {
		t.Fatal(err)
	}
	if err = s.Delete(acc.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "auth.json")); !os.IsNotExist(err) {
		t.Fatal("managed credentials survived removal")
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "history.jsonl")); err != nil {
		t.Fatal("history was removed", err)
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "state_5.sqlite")); err != nil {
		t.Fatal("history database was removed", err)
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "private")); !os.IsNotExist(err) {
		t.Fatal("private data survived removal")
	}
	got, err := os.ReadFile(filepath.Join(source, "auth.json"))
	if err != nil || string(got) != string(auth) {
		t.Fatal("source credentials changed")
	}
}

func TestCodexStagedLoginPreservesConcurrentCredentials(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	ctx := context.Background()
	attempt, err := s.BeginCodexLogin("", "")
	if err != nil {
		t.Fatal(err)
	}
	if acc, err := s.CompleteCodexLogin(ctx, attempt); err != nil || acc != nil {
		t.Fatal("registered an incomplete login", err)
	}
	if err = os.WriteFile(filepath.Join(attempt.Home, "auth.json"), codexTestAuth("first"), 0600); err != nil {
		t.Fatal(err)
	}
	acc, err := s.CompleteCodexLogin(ctx, attempt)
	if err != nil {
		t.Fatal(err)
	}
	s.EndCodexLogin(attempt)
	reauth, err := s.BeginCodexLogin(acc.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndCodexLogin(reauth)
	if err = os.WriteFile(filepath.Join(reauth.Home, "auth.json"), codexTestAuth("new"), 0600); err != nil {
		t.Fatal(err)
	}
	concurrent := codexTestAuth("concurrent")
	if err = os.WriteFile(filepath.Join(acc.HomePath, "auth.json"), concurrent, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.CompleteCodexLogin(ctx, reauth); err == nil {
		t.Fatal("overwrote concurrent credentials")
	}
	got, err := os.ReadFile(filepath.Join(acc.HomePath, "auth.json"))
	if err != nil || string(got) != string(concurrent) {
		t.Fatal("concurrent login not preserved")
	}
	s.EndCodexLogin(reauth)
	reauth, err = s.BeginCodexLogin(acc.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	defer s.EndCodexLogin(reauth)
	newAuth := codexTestAuth("new")
	if err = os.WriteFile(filepath.Join(reauth.Home, "auth.json"), newAuth, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.CompleteCodexLogin(ctx, reauth); err != nil {
		t.Fatal(err)
	}
	got, err = os.ReadFile(filepath.Join(acc.HomePath, "auth.json"))
	if err != nil || string(got) != string(newAuth) {
		t.Fatal("completed login was not published")
	}
}

func TestCodexOAuthRejectsPinnedCustomProvider(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	if err := os.Mkdir(filepath.Join(root, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".codex", "config.toml"), []byte("model_provider = 'custom'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	if _, err = s.BeginCodexLogin("", ""); err == nil {
		t.Fatal("accepted a configuration that bypasses OpenAI authentication")
	}
}
