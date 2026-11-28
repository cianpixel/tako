package api

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/tako-dev/tako/internal/storage"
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
	var current agentLaunchSettings
	if err := json.Unmarshal([]byte(`{"agentPermissionMode":"auto-edit","agentConfigs":{"codex":{"permissionOverride":"inherit"}}}`), &current); err != nil {
		t.Fatal(err)
	}
	want := "codex --sandbox workspace-write --ask-for-approval on-request"
	if got := s.agentCommandPrefix("codex", &current); got != want {
		t.Errorf("current settings: got %q, want %q", got, want)
	}
	current.AgentPermissionMode = "full-access"
	want = "codex --dangerously-bypass-approvals-and-sandbox"
	if got := s.agentCommandPrefix("codex", &current); got != want {
		t.Errorf("handoff prefix: got %q, want %q", got, want)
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
