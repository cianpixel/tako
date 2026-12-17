package storage

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestOpenEnsuresIndependentTablesWithNewerMigrationLineage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
		INSERT INTO schema_migrations VALUES (15, 'original');
		CREATE TABLE preserved_data(value TEXT); INSERT INTO preserved_data VALUES ('keep');`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		store, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, table := range []string{"activity_events", "workspace_tasks"} {
			var count int
			if err := store.SQL.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&count); err != nil || count != 1 {
				t.Fatalf("%s missing: count=%d err=%v", table, count, err)
			}
		}
		var value, applied string
		if err := store.SQL.QueryRow(`SELECT value FROM preserved_data`).Scan(&value); err != nil || value != "keep" {
			t.Fatalf("existing data lost: %q %v", value, err)
		}
		if err := store.SQL.QueryRow(`SELECT applied_at FROM schema_migrations WHERE version=15`).Scan(&applied); err != nil || applied != "original" {
			t.Fatalf("migration history changed: %q %v", applied, err)
		}
		if err := store.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
