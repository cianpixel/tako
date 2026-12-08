package accounts

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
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

	cmd, err := EnsureCodexHookScript(filepath.Join(dir, "tako"))
	if err != nil {
		t.Fatalf("EnsureCodexHookScript: %v", err)
	}
	// First install an older --hook command, then upgrade to the fixed script path
	if err := InstallCodexHooks(dir, `"C:/Users/Test/tako-desktop.exe" --hook`); err != nil {
		t.Fatalf("InstallCodexHooks legacy: %v", err)
	}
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

func TestRemoveMatchingTrustTablesOnlyRemovesOwnedHashes(t *testing.T) {
	takoKey := `/home/me/.codex/hooks.json:session_start:0:0`
	userKey := `/home/me/.codex/hooks.json:stop:0:0`
	changedKey := `/home/me/.codex/hooks.json:pre_tool_use:0:0`
	content := "[other]\nvalue = 1\n\n" +
		`[hooks.state."` + takoKey + `"] # managed trust` + "\nenabled = true\ntrusted_hash = \"sha256:TAKO\"\n\n" +
		`[hooks.state."` + userKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:USER\"\n\n" +
		`[hooks.state."` + changedKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:CHANGED\"\n\n" +
		"[note]\nbody = \"\"\"\n" + `[hooks.state."` + takoKey + `"]` + "\ntrusted_hash = \"sha256:TAKO\"\n\"\"\"\n"

	updated, changed := removeMatchingTrustTables(content, map[string]string{
		takoKey: "sha256:TAKO", changedKey: "sha256:EXPECTED",
	})
	if !changed {
		t.Fatal("expected Tako's matching trust table to be removed")
	}
	if strings.Count(updated, takoKey) != 1 {
		t.Fatal("expected only the header-like text inside the multiline string to remain")
	}
	if !strings.Contains(updated, userKey) || !strings.Contains(updated, "sha256:USER") {
		t.Fatal("user trust table was changed")
	}
	if !strings.Contains(updated, changedKey) || !strings.Contains(updated, "sha256:CHANGED") {
		t.Fatal("trust table with a different hash was changed")
	}
	if !strings.Contains(updated, "body = \"\"\"") || !strings.Contains(updated, "sha256:TAKO") {
		t.Fatal("TOML content inside a multiline string was modified")
	}
}

func TestRevokeCodexHookTrustRemovesOwnedConfigAndCacheEntries(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TAKO_HOME", filepath.Join(root, "data"))
	home := filepath.Join(root, "codex-home")
	hookCommand := filepath.ToSlash(filepath.Join(root, "data", "hooks", "codex-hook.cmd"))
	if err := os.MkdirAll(filepath.Dir(hookCommand), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatal(err)
	}
	takoKey := filepath.ToSlash(filepath.Join(home, "hooks.json")) + ":session_start:0:0"
	userKey := filepath.ToSlash(filepath.Join(home, "hooks.json")) + ":stop:0:0"
	config := `[hooks.state."` + takoKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:TAKO\"\n\n" +
		`[hooks.state."` + userKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:USER\"\n"
	configPath := filepath.Join(home, "config.toml")
	if err := os.WriteFile(configPath, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	cachePath := codexHookTrustCachePath(hookCommand)
	cache := codexHookTrustCache{Homes: map[string]codexHookTrustRecord{
		codexHookTrustHomeKey(home): {
			Command: hookCommand, CodexPath: `C:\codex.exe`, CodexVersion: "codex-cli 1.0",
			HooksHash: "hooks-hash", ConfigHash: "config-hash",
			TrustEntries: map[string]string{takoKey: "sha256:TAKO"},
		},
	}}
	cacheBytes, err := json.Marshal(cache)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cachePath, cacheBytes, 0o600); err != nil {
		t.Fatal(err)
	}

	if err := RevokeCodexHookTrust(home, hookCommand); err != nil {
		t.Fatalf("RevokeCodexHookTrust: %v", err)
	}
	updated, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(updated), takoKey) || strings.Contains(string(updated), "sha256:TAKO") {
		t.Fatal("Tako trust entry remained after revocation")
	}
	if !strings.Contains(string(updated), userKey) || !strings.Contains(string(updated), "sha256:USER") {
		t.Fatal("unrelated user trust entry was removed")
	}
	if _, err := os.Stat(cachePath); !os.IsNotExist(err) {
		t.Fatalf("expected empty trust cache to be removed, stat error=%v", err)
	}
}

func TestNewAndImportedCodexAccountsInstallHooks(t *testing.T) {
	tmp := t.TempDir()
	db, err := storage.Open(filepath.Join(tmp, "tako.db"))
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(db.SQL, filepath.Join(tmp, "codex-homes"))
	hookCmd, err := EnsureCodexHookScript(filepath.Join(tmp, "data"))
	if err != nil {
		t.Fatalf("EnsureCodexHookScript: %v", err)
	}
	svc.SetCodexHookCommand(hookCmd)

	ctx := context.Background()
	managed, err := svc.CreateManagedCodexAccount(ctx, "Account A")
	if err != nil {
		t.Fatalf("CreateManagedCodexAccount: %v", err)
	}
	if _, err := os.Stat(filepath.Join(managed.HomePath, "hooks.json")); err != nil {
		t.Fatalf("expected hooks.json in managed account home: %v", err)
	}

	importDir := filepath.Join(tmp, "imported-codex")
	if err := os.MkdirAll(importDir, 0o700); err != nil {
		t.Fatal(err)
	}
	imported, err := svc.ImportCodexHome(ctx, "Account B", importDir)
	if err != nil {
		t.Fatalf("ImportCodexHome: %v", err)
	}
	if _, err := os.Stat(filepath.Join(imported.HomePath, "hooks.json")); err != nil {
		t.Fatalf("expected hooks.json in imported account home: %v", err)
	}

	// Disabling hooks should skip hooks.json for subsequent new accounts
	svc.SetCodexHookCommand("")
	managedNoHook, err := svc.CreateManagedCodexAccount(ctx, "Account C")
	if err != nil {
		t.Fatalf("CreateManagedCodexAccount (disabled): %v", err)
	}
	if _, err := os.Stat(filepath.Join(managedNoHook.HomePath, "hooks.json")); !os.IsNotExist(err) {
		t.Fatalf("expected no hooks.json when hook command is cleared, got err=%v", err)
	}
}
