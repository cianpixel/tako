package terminal

import (
	"database/sql"
	"testing"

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
