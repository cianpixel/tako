package accounts

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestInstallCodexHooksPreservesExistingAndIsIdempotent(t *testing.T) {
	dir := t.TempDir()
	hooksPath := filepath.Join(dir, "hooks.json")
	initial := `{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "C:/custom/other-hook.cmd", "timeout": 10 }
        ]
      }
    ]
  }
}`
	if err := os.WriteFile(hooksPath, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}

	cmd := `"C:/Users/Test/tako-desktop.exe" --hook`
	if err := InstallCodexHooks(dir, cmd); err != nil {
		t.Fatalf("InstallCodexHooks first call: %v", err)
	}
	// Second call must be idempotent (no duplicate entries)
	if err := InstallCodexHooks(dir, cmd); err != nil {
		t.Fatalf("InstallCodexHooks second call: %v", err)
	}

	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed struct {
		Hooks map[string][]struct {
			Hooks []struct {
				Command string `json:"command"`
			} `json:"hooks"`
		} `json:"hooks"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	stopEntries := parsed.Hooks["Stop"]
	if len(stopEntries) != 2 {
		t.Fatalf("expected 2 Stop hook groups (existing + tako), got %d", len(stopEntries))
	}
	if stopEntries[0].Hooks[0].Command != "C:/custom/other-hook.cmd" {
		t.Fatalf("existing hook was not preserved: %+v", stopEntries[0])
	}
	if stopEntries[1].Hooks[0].Command != cmd {
		t.Fatalf("tako hook mismatch: %+v", stopEntries[1])
	}
}
