package history

import (
	"context"
	"fmt"
	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/storage"
	"os"
	"path/filepath"
	"testing"
)

func BenchmarkUnchangedCodexDirectory(b *testing.B) {
	root := b.TempDir()
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	home := filepath.Join(root, "home")
	dir := filepath.Join(home, "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		b.Fatal(err)
	}
	if _, err := db.SQL.Exec(`INSERT INTO accounts(id,provider,display_name,home_path,source_type,status,created_at,updated_at) VALUES('account','codex','Fixture',?,'imported','ready','now','now')`, home); err != nil {
		b.Fatal(err)
	}
	tx, err := db.SQL.Begin()
	if err != nil {
		b.Fatal(err)
	}
	for i := 0; i < 1000; i++ {
		path := filepath.Join(dir, fmt.Sprintf("%04d.jsonl", i))
		if err := os.WriteFile(path, []byte("{}\n"), 0600); err != nil {
			b.Fatal(err)
		}
		info, _ := os.Stat(path)
		_, err = tx.Exec(`INSERT INTO native_sessions(id,provider,owner_account_id,native_session_id,title,turn_count,source_path,source_mtime_ns,availability,resumability,created_at,updated_at,last_active_at) VALUES(?,'codex','account',?,'Fixture',1,?,?,'available','resumable','now','now','now')`, fmt.Sprint(i), fmt.Sprint(i), path, info.ModTime().UnixNano())
		if err != nil {
			b.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		b.Fatal(err)
	}
	svc := NewService(db.SQL, accounts.NewService(db.SQL, root), projects.NewService(db.SQL), nil)
	acc := accounts.Account{ID: "account", HomePath: home}
	b.ResetTimer()
	for b.Loop() {
		if err := svc.scanCodexDir(context.Background(), acc, dir, false); err != nil {
			b.Fatal(err)
		}
	}
}

func TestCodexBatchMtimeCachePreservesChanges(t *testing.T) {
	root := t.TempDir()
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	home := filepath.Join(root, "home")
	dir := filepath.Join(home, "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	_, err = db.SQL.Exec(`INSERT INTO accounts(id,provider,display_name,home_path,source_type,status,created_at,updated_at) VALUES('fixture','codex','Fixture',?,'imported','ready','now','now')`, home)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "rollout.jsonl")
	data := `{"timestamp":"2026-12-01T12:00:00Z","type":"session_meta","payload":{"id":"fixture"}}
{"timestamp":"2026-12-01T12:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"first prompt"}]}}
`
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	svc := NewService(db.SQL, accounts.NewService(db.SQL, root), projects.NewService(db.SQL), nil)
	acc := accounts.Account{ID: "fixture", HomePath: home}
	if err := svc.scanCodexDir(context.Background(), acc, dir, false); err != nil {
		t.Fatal(err)
	}
	if _, err := db.SQL.Exec(`UPDATE native_sessions SET title='unchanged-marker'`); err != nil {
		t.Fatal(err)
	}
	if err := svc.scanCodexDir(context.Background(), acc, dir, false); err != nil {
		t.Fatal(err)
	}
	var title string
	if err := db.SQL.QueryRow(`SELECT title FROM native_sessions WHERE native_session_id='fixture'`).Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title != "unchanged-marker" {
		t.Fatal("unchanged file was reparsed")
	}
	data += `{"timestamp":"2026-12-01T12:00:02Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"new prompt"}]}}
`
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	if err := svc.scanCodexDir(context.Background(), acc, dir, false); err != nil {
		t.Fatal(err)
	}
	if err := db.SQL.QueryRow(`SELECT title FROM native_sessions WHERE native_session_id='fixture'`).Scan(&title); err != nil {
		t.Fatal(err)
	}
	var turns int
	if err := db.SQL.QueryRow(`SELECT turn_count FROM native_sessions WHERE native_session_id='fixture'`).Scan(&turns); err != nil {
		t.Fatal(err)
	}
	if turns != 2 {
		t.Fatal("changed file was skipped", turns)
	}
}

func TestAntigravityUnchangedFileSkipsWritesAndAppendRefreshes(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := NewService(db.SQL, accounts.NewService(db.SQL, root), projects.NewService(db.SQL), nil)
	updates := 0
	svc.onUpdate = func(_, _ string) { updates++ }
	dir := filepath.Join(root, ".gemini", "antigravity-cli")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "history.jsonl")
	first := `{"conversationId":"fixture","display":"first prompt","timestamp":1796126400000}` + "\n"
	if err := os.WriteFile(path, []byte(first), 0600); err != nil {
		t.Fatal(err)
	}
	if err := svc.ScanAntigravityHistory(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.SQL.Exec(`UPDATE native_sessions SET title='unchanged-marker' WHERE provider='antigravity'`); err != nil {
		t.Fatal(err)
	}
	if err := svc.ScanAntigravityHistory(context.Background()); err != nil {
		t.Fatal(err)
	}
	var title string
	if err := db.SQL.QueryRow(`SELECT title FROM native_sessions WHERE provider='antigravity'`).Scan(&title); err != nil {
		t.Fatal(err)
	}
	if title != "unchanged-marker" {
		t.Fatal("unchanged AGY file rewrote history")
	}
	if updates != 1 {
		t.Fatal("unchanged AGY history emitted an update", updates)
	}
	if err := os.WriteFile(path, []byte(first+`{"conversationId":"fixture","display":"new prompt","timestamp":1796126401000}`+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := svc.ScanAntigravityHistory(context.Background()); err != nil {
		t.Fatal(err)
	}
	var turns int
	if err := db.SQL.QueryRow(`SELECT turn_count FROM native_sessions WHERE provider='antigravity'`).Scan(&turns); err != nil {
		t.Fatal(err)
	}
	if turns != 2 {
		t.Fatal("appended AGY prompt was lost", turns)
	}
	if updates != 2 {
		t.Fatal("appended AGY history did not notify the open UI", updates)
	}
}
