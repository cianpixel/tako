package accounts

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func TestCodexHistorySharingTogglePreservesHistoryAndDatabases(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	store, source := filepath.Join(root, ".codex"), filepath.Join(root, "source")
	if err = os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(source, "auth.json"), codexTestAuth("access"), 0600); err != nil {
		t.Fatal(err)
	}
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	if err = s.EnableSharedCodexSessions(filepath.Join(store, "sessions")); err != nil {
		t.Fatal(err)
	}
	acc, err := s.ImportCodexCredentials(context.Background(), "", source)
	if err != nil {
		t.Fatal(err)
	}
	if !sharedCodexHistoryReady(acc.HomePath, store) {
		t.Fatal("initial sharing was not enabled")
	}
	shared := filepath.Join(store, "sessions", "shared.jsonl")
	if err = os.WriteFile(shared, []byte("shared"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(acc.HomePath, "state_5.sqlite"), []byte("old index"), 0600); err != nil {
		t.Fatal(err)
	}
	lockPath := filepath.Join(store, "thread-writer-locks", "12345678-1234-1234-1234-123456789abc.lock")
	lockFile, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err = lockCodexFile(lockFile); err != nil {
		t.Fatal(err)
	}
	if err = s.SetCodexHistorySharing(false); err == nil {
		t.Fatal("disabled sharing while a writer was active")
	}
	if !s.CodexHistorySharingEnabled() || !sharedCodexHistoryReady(acc.HomePath, store) {
		t.Fatal("failed disable changed sharing")
	}
	unlockCodexFile(lockFile)
	if err = lockFile.Close(); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(lockPath); err != nil {
		t.Fatal(err)
	}
	if err = s.SetCodexHistorySharing(false); err != nil {
		t.Fatal(err)
	}
	if s.CodexHistorySharingEnabled() || s.SharedCodexSqliteDir() != "" {
		t.Fatal("sharing stayed enabled")
	}
	if sameHistoryDirectory(filepath.Join(acc.HomePath, "sessions"), filepath.Join(store, "sessions")) {
		t.Fatal("account is still linked")
	}
	if b, err := os.ReadFile(shared); err != nil || string(b) != "shared" {
		t.Fatal("shared history was lost")
	}
	if _, err = os.Stat(filepath.Join(acc.HomePath, "state_5.sqlite")); !os.IsNotExist(err) {
		t.Fatal("old index was not set aside")
	}
	holding, err := os.ReadDir(filepath.Join(acc.HomePath, ".tako-pre-share-db"))
	if err != nil || len(holding) != 1 {
		t.Fatal("index backup missing", err)
	}
	if b, err := os.ReadFile(filepath.Join(acc.HomePath, ".tako-pre-share-db", holding[0].Name(), "state_5.sqlite")); err != nil || string(b) != "old index" {
		t.Fatal("index backup was damaged")
	}
	restarted := NewService(db.SQL, filepath.Join(root, "homes"))
	if err = restarted.EnableSharedCodexSessions(filepath.Join(store, "sessions")); err != nil {
		t.Fatal(err)
	}
	if restarted.CodexHistorySharingEnabled() || sameHistoryDirectory(filepath.Join(acc.HomePath, "sessions"), filepath.Join(store, "sessions")) {
		t.Fatal("disabled sharing did not survive restart")
	}
	s = restarted
	if err = os.WriteFile(filepath.Join(acc.HomePath, "sessions", "private.jsonl"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = s.SetCodexHistorySharing(true); err != nil {
		t.Fatal(err)
	}
	if !sharedCodexHistoryReady(acc.HomePath, store) {
		t.Fatal("sharing was not restored")
	}
	if b, err := os.ReadFile(filepath.Join(store, "sessions", "private.jsonl")); err != nil || string(b) != "private" {
		t.Fatal("private history was not preserved")
	}
	configPath := filepath.Join(acc.HomePath, "config.toml")
	before, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	pinned := []byte("sqlite_home = '" + filepath.ToSlash(store) + "'\n" + string(before))
	if err = os.WriteFile(configPath, pinned, 0600); err != nil {
		t.Fatal(err)
	}
	if err = s.SetCodexHistorySharing(false); err == nil {
		t.Fatal("disabled sharing while config pinned the shared database")
	}
	if !s.CodexHistorySharingEnabled() || !sharedCodexHistoryReady(acc.HomePath, store) {
		t.Fatal("failed unshare did not restore sharing")
	}
}

func TestSharedCodexHistoryKeepsConflictsAndLinksArchives(t *testing.T) {
	root := t.TempDir()
	store := filepath.Join(root, "store")
	home := filepath.Join(root, "account")
	for _, dir := range []string{filepath.Join(store, "sessions", "2026"), filepath.Join(home, "sessions", "2026"), filepath.Join(home, "archived_sessions")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(store, "sessions", "2026", "conflict.jsonl"), "shared")
	write(filepath.Join(home, "sessions", "2026", "conflict.jsonl"), "private")
	write(filepath.Join(home, "archived_sessions", "archive.jsonl"), "archive")
	s := &Service{sharedCodexSessionsDir: filepath.Join(store, "sessions")}
	if err := s.ensureSharedSessionsForHome(home); err != nil {
		t.Fatal(err)
	}
	if !sharedCodexHistoryReady(home, store) {
		t.Fatal("history and lock folders are not shared")
	}
	for path, expected := range map[string]string{
		filepath.Join(store, "sessions", "2026", "conflict.jsonl"):                   "shared",
		filepath.Join(home, "sessions"+historyMergeSuffix, "2026", "conflict.jsonl"): "private",
		filepath.Join(store, "archived_sessions", "archive.jsonl"):                   "archive",
	} {
		got, err := os.ReadFile(path)
		if err != nil || string(got) != expected {
			t.Fatalf("%s: got %q, %v", path, got, err)
		}
	}
	if err := s.ensureSharedSessionsForHome(home); err != nil {
		t.Fatal(err)
	}
	if !keepCodexHistory("sessions" + historyMergeSuffix) {
		t.Fatal("account deletion would discard conflicts")
	}
}

func TestCodexHistoryMergeRecordsIndexWork(t *testing.T) {
	root := t.TempDir()
	source, store := filepath.Join(root, "source"), filepath.Join(root, "store")
	if err := os.MkdirAll(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(store, 0700); err != nil {
		t.Fatal(err)
	}
	thread := "12345678-1234-1234-1234-123456789abc"
	if err := os.WriteFile(filepath.Join(source, "rollout-2026-11-30T00-00-00-"+thread+".jsonl"), []byte("history"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := mergeCodexHistory(source, store, true, store); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(filepath.Join(store, codexIndexPendingDir))
	if err != nil || len(entries) != 1 || !strings.HasPrefix(entries[0].Name(), thread+".") {
		t.Fatalf("missing index marker: %v %v", entries, err)
	}
}

func TestCodexHistoryMergeFailureKeepsOriginalFiles(t *testing.T) {
	root := t.TempDir()
	source, target := filepath.Join(root, "source"), filepath.Join(root, "target")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "a.jsonl"), []byte("history"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "outside"), []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "outside"), filepath.Join(source, "z-link")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if err := mergeCodexHistory(source, target, false, ""); err == nil {
		t.Fatal("accepted a history symlink")
	}
	got, err := os.ReadFile(filepath.Join(source, "a.jsonl"))
	if err != nil || string(got) != "history" {
		t.Fatal("failed merge removed original history")
	}
}

func TestSharedCodexHistoryDefersForLocksAndKeepsForeignLinks(t *testing.T) {
	root := t.TempDir()
	home, store := filepath.Join(root, "home"), filepath.Join(root, "store")
	locks := filepath.Join(home, "thread-writer-locks")
	if err := os.MkdirAll(locks, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(locks, "active"), []byte("lock"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &Service{sharedCodexSessionsDir: filepath.Join(store, "sessions")}
	if err := s.ensureSharedSessionsForHome(home); err == nil {
		t.Fatal("linked an unverified writer lock")
	}
	if _, err := os.Stat(filepath.Join(locks, "active")); err != nil {
		t.Fatal("lock was not preserved", err)
	}
	if sharedCodexHistoryReady(home, store) {
		t.Fatal("incomplete history incorrectly marked ready")
	}
	foreign := filepath.Join(root, "foreign")
	if err := os.Mkdir(foreign, 0700); err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(root, "linked")
	if err := createDirJunctionOrSymlink(source, foreign); err != nil {
		t.Fatal(err)
	}
	if err := shareCodexHistoryDirectory(source, filepath.Join(store, "other"), false); err == nil {
		t.Fatal("replaced a user-owned link")
	}
	if !sameHistoryDirectory(source, foreign) {
		t.Fatal("user-owned link was changed")
	}
}
