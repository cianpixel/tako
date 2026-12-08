package api

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func TestAgentCommandsHonorPermissionSettings(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "settings.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	raw := json.RawMessage(`{"agentPermissionMode":"full-access","agentConfigs":{"codex":{"permissionOverride":"default","extraArgs":"--model test"},"antigravity":{"permissionOverride":"auto-edit"}}}`)
	if err := db.SetSetting("app_settings", raw); err != nil {
		t.Fatal(err)
	}
	s := &Server{DB: db}
	cases := []struct{ provider, want string }{
		{"codex", "codex --model test resume --no-alt-screen session-id"},
		{"antigravity", "agy --mode accept-edits --conversation session-id"},
	}
	for _, tc := range cases {
		if got := s.buildResumeCommand(tc.provider, "session-id", nil); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.provider, got, tc.want)
		}
	}
	// SQLite app_settings is authoritative even if a stale client supplies agent_settings
	var stale agentLaunchSettings
	if err := json.Unmarshal([]byte(`{"agentPermissionMode":"auto-edit","agentConfigs":{"codex":{"permissionOverride":"inherit"}}}`), &stale); err != nil {
		t.Fatal(err)
	}
	if got := s.agentCommandPrefix("codex", &stale); got != "codex --model test" {
		t.Errorf("sqlite authoritative over stale client: got %q, want %q", got, "codex --model test")
	}
	// When DB has no app_settings row, fallback to supplied settings works
	sNoDB := &Server{}
	want := "codex --sandbox workspace-write --ask-for-approval on-request"
	if got := sNoDB.agentCommandPrefix("codex", &stale); got != want {
		t.Errorf("fallback without db: got %q, want %q", got, want)
	}
}

func TestEnsureAgentPermissionFlagsFromSQLite(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "test.db")
	db, err := storage.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()

	raw := json.RawMessage(`{"agentPermissionMode":"full-access","agentConfigs":{"codex":{"permissionOverride":"inherit"},"antigravity":{"permissionOverride":"inherit"}}}`)
	if err := db.SetSetting("app_settings", raw); err != nil {
		t.Fatalf("set setting: %v", err)
	}
	s := &Server{DB: db}

	if got := s.ensureAgentPermissionFlags("codex -m gpt-6-luna"); got != "codex --dangerously-bypass-approvals-and-sandbox -m gpt-6-luna" {
		t.Errorf("codex full-access injection: got %q", got)
	}
	if got := s.ensureAgentPermissionFlags("agy --model gemini-4-neon"); got != "agy --dangerously-skip-permissions --model gemini-4-neon" {
		t.Errorf("agy full-access injection: got %q", got)
	}
	// Must not double-inject or touch login commands
	if got := s.ensureAgentPermissionFlags("codex --dangerously-bypass-approvals-and-sandbox -m gpt-6-luna"); got != "codex --dangerously-bypass-approvals-and-sandbox -m gpt-6-luna" {
		t.Errorf("codex already has flag: got %q", got)
	}
	if got := s.ensureAgentPermissionFlags("codex login"); got != "codex login" {
		t.Errorf("codex login untouched: got %q", got)
	}
}
