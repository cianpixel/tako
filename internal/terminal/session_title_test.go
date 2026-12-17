package terminal

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func TestSyncNativeSessionTitleRespectsSessionOwner(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, query := range []string{
		`CREATE TABLE accounts(id TEXT PRIMARY KEY, provider TEXT)`,
		`CREATE TABLE native_sessions(id TEXT PRIMARY KEY, provider TEXT, owner_account_id TEXT, native_session_id TEXT, title TEXT)`,
		`INSERT INTO accounts VALUES ('a','codex'),('b','codex'),('c','antigravity')`,
		`INSERT INTO native_sessions VALUES ('one','codex','a','shared','old'),('two','codex','b','shared','old'),('three','antigravity','c','shared','old'),('unique','codex','a','unique','old')`,
	} {
		if _, err := db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	m := NewManager(db, nil)
	account := "a"
	m.syncNativeSessionTitle(Info{AccountID: &account, NativeSessionID: "shared", Title: "new"})
	m.syncNativeSessionTitle(Info{NativeSessionID: "shared", Title: "unsafe"})
	m.syncNativeSessionTitle(Info{NativeSessionID: "unique", Title: "unique title"})
	for id, want := range map[string]string{"one": "new", "two": "old", "three": "old", "unique": "unique title"} {
		var got string
		if err := db.QueryRow(`SELECT title FROM native_sessions WHERE id=?`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("%s: got %q, want %q", id, got, want)
		}
	}
}

func TestAntigravityGeneratedTitleUpdatesLiveTerminal(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	cache := filepath.Join(home, ".gemini", "antigravity-cli", "cache")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, "conversation_metadata.json"), []byte(`{"conversations":{"conv":{"summary":{"Title":"Network Connection Ping Test"}}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	updated := make(chan Info, 1)
	m := NewManager(nil, func(event string, payload any) {
		if event == "terminal.updated" {
			updated <- payload.(Info)
		}
	})
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", Title: "ping", NativeSessionID: "conv"}, activity: newActivityTracker("agy", "agy")}
	mt.mu.Lock()
	m.startAntigravityTitleWatcherLocked(mt)
	mt.mu.Unlock()
	select {
	case info := <-updated:
		if info.Title != "Network Connection Ping Test" {
			t.Fatalf("got %q", info.Title)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("generated title not published")
	}
	mt.mu.Lock()
	_, _, _, title := mt.activity.OnOutput([]byte("\x1b]0;old title\x07"), time.Now())
	mt.info.Status = "exited"
	mt.mu.Unlock()
	if title != "" {
		t.Fatalf("OSC overwrote generated title: %q", title)
	}
}
