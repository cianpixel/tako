//go:build windows

package api

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
)

func TestOfflineNotificationPreferences(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "settings.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db}
	info := terminal.Info{ActivityState: "permission", CWD: `C:\work`}
	if !s.offlineNotificationAllowed(info) {
		t.Fatal("default notification should be enabled")
	}
	if err := db.SetSetting("app_settings", json.RawMessage(`{"notifications":{"agentNeedsInput":false}}`)); err != nil {
		t.Fatal(err)
	}
	if s.offlineNotificationAllowed(info) {
		t.Fatal("disabled permission alert must be suppressed")
	}
	if err := db.SetSetting("app_settings", json.RawMessage(`{"notifications":{"sound":"none"}}`)); err != nil {
		t.Fatal(err)
	}
	if !s.offlineNotificationSilent() {
		t.Fatal("sound none must be silent")
	}
	if err := db.SetSetting("worktree_meta", json.RawMessage(`{"c:/work":{"muted":true}}`)); err != nil {
		t.Fatal(err)
	}
	if s.offlineNotificationAllowed(info) {
		t.Fatal("muted workspace must be suppressed")
	}
}
