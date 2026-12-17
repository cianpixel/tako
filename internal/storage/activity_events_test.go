package storage

import (
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/terminal"
)

func TestActivityEventsPersistDeduplicateAndIgnoreShells(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.sqlite")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	info := terminal.Info{ID: "trm_1", Command: "codex", Title: "Fix task", CWD: "/work", Status: "running", ActivityState: "done", ActivityTurnID: "thread/turn", ActivityUpdatedAt: "2026-01-02T03:04:05Z"}
	if err = db.RecordTerminalActivity("terminal.activity", info); err != nil {
		t.Fatal(err)
	}
	info.LastPreview = "Completed work"
	if err = db.RecordTerminalActivity("terminal.turn_completed", info); err != nil {
		t.Fatal(err)
	}
	info.ID = "shell"
	info.Command = "powershell"
	if err = db.RecordTerminalActivity("terminal.activity", info); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	items, err := db.ListActivityEvents()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ActivityKey != "terminal:trm_1:thread/turn:done" || items[0].Body != "Completed work" || items[0].Provider != "codex" {
		t.Fatalf("unexpected persisted activity: %#v", items)
	}
}
