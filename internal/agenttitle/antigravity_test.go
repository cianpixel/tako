package agenttitle

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestAntigravityTitlesUseSummaryBeforeMetadata(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "cache"), 0700); err != nil {
		t.Fatal(err)
	}
	metadata := `{"conversations":{"one":{"summary":{"Title":"Old title"}},"two":{"summary":{"Title":"Metadata title"}}}}`
	if err := os.WriteFile(filepath.Join(root, "cache", "conversation_metadata.json"), []byte(metadata), 0600); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(root, "conversation_summaries.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT); INSERT INTO conversation_summaries VALUES ('one','Network Connection Ping Test'),('two',' ');`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	titles := AntigravityTitles(root)
	if titles["one"] != "Network Connection Ping Test" || titles["two"] != "Metadata title" {
		t.Fatalf("unexpected titles: %#v", titles)
	}
	if _, err := os.Stat(filepath.Join(root, "conversation_summaries.db")); err != nil {
		t.Fatal(err)
	}
}
