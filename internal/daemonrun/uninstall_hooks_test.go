package daemonrun

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/accounts"
)

func TestRunUninstallHooksCleansCodexAntigravityAndCache(t *testing.T) {
	root := t.TempDir()
	takoHome := filepath.Join(root, ".tako")
	codexHome := filepath.Join(root, ".codex")
	t.Setenv("TAKO_HOME", takoHome)
	t.Setenv("CODEX_HOME", codexHome)
	t.Setenv("USERPROFILE", root)
	t.Setenv("HOME", root)

	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(takoHome, "hooks"), 0o700); err != nil {
		t.Fatal(err)
	}

	// Seed Codex hooks.json with one Tako-managed hook and one unrelated user hook.
	codexHooks := map[string]any{
		"hooks": map[string]any{
			"Stop": []any{
				map[string]any{
					"hooks": []any{
						map[string]any{"type": "command", "command": `C:\Program Files\Tako\tako.exe hook`},
					},
				},
				map[string]any{
					"hooks": []any{
						map[string]any{"type": "command", "command": "echo user-hook"},
					},
				},
			},
		},
	}
	rawHooks, _ := json.MarshalIndent(codexHooks, "", "  ")
	if err := os.WriteFile(filepath.Join(codexHome, "hooks.json"), rawHooks, 0o600); err != nil {
		t.Fatal(err)
	}

	// Seed Codex config.toml and trust cache with one Tako trust entry and one user trust entry.
	takoTrustKey := filepath.ToSlash(filepath.Join(codexHome, "hooks.json")) + ":stop:0:0"
	userTrustKey := filepath.ToSlash(filepath.Join(codexHome, "hooks.json")) + ":session_start:0:0"
	configToml := `[hooks.state."` + takoTrustKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:TAKO\"\n\n" +
		`[hooks.state."` + userTrustKey + `"]` + "\nenabled = true\ntrusted_hash = \"sha256:USER\"\n"
	if err := os.WriteFile(filepath.Join(codexHome, "config.toml"), []byte(configToml), 0o600); err != nil {
		t.Fatal(err)
	}
	homeKey := codexHome
	if runtime.GOOS == "windows" {
		homeKey = strings.ToLower(homeKey)
	}
	cacheData := map[string]any{
		"homes": map[string]any{
			homeKey: map[string]any{
				"command":       `C:\Program Files\Tako\tako.exe hook`,
				"codex_path":    `C:\codex.exe`,
				"codex_version": "codex-cli 1.0",
				"hooks_hash":    "h1",
				"config_hash":   "c1",
				"trust_entries": map[string]string{takoTrustKey: "sha256:TAKO"},
			},
		},
	}
	rawCache, _ := json.Marshal(cacheData)
	cachePath := filepath.Join(takoHome, "codex-hook-trust.json")
	if err := os.WriteFile(cachePath, rawCache, 0o600); err != nil {
		t.Fatal(err)
	}

	// Seed Antigravity hooks.json with Tako bundle + unrelated user bundle.
	if err := accounts.InstallAntigravityHooks(takoHome); err != nil {
		t.Fatalf("InstallAntigravityHooks: %v", err)
	}
	agyHooksPath := filepath.Join(root, ".gemini", "config", "hooks.json")
	agyRaw, err := os.ReadFile(agyHooksPath)
	if err != nil {
		t.Fatalf("read agy hooks: %v", err)
	}
	agyRoot := map[string]any{}
	if err := json.Unmarshal(agyRaw, &agyRoot); err != nil {
		t.Fatalf("parse agy hooks: %v", err)
	}
	agyRoot["custom-user-bundle"] = map[string]any{"Stop": []any{}}
	agyUpdated, _ := json.MarshalIndent(agyRoot, "", "  ")
	if err := os.WriteFile(agyHooksPath, agyUpdated, 0o600); err != nil {
		t.Fatal(err)
	}

	if err := RunUninstallHooks(); err != nil {
		t.Fatalf("RunUninstallHooks: %v", err)
	}

	// Verify Codex hooks.json removed Tako hook and kept user hook.
	gotCodexHooks, err := os.ReadFile(filepath.Join(codexHome, "hooks.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(gotCodexHooks), "tako.exe") {
		t.Fatalf("expected Tako Codex hook to be removed, got: %s", string(gotCodexHooks))
	}
	if !strings.Contains(string(gotCodexHooks), "echo user-hook") {
		t.Fatalf("expected unrelated user Codex hook to remain, got: %s", string(gotCodexHooks))
	}

	// Verify Codex config.toml removed Tako trust entry and kept user trust entry.
	gotConfig, err := os.ReadFile(filepath.Join(codexHome, "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(gotConfig), "sha256:TAKO") {
		t.Fatalf("expected Tako trust entry to be removed, got: %s", string(gotConfig))
	}
	if !strings.Contains(string(gotConfig), "sha256:USER") {
		t.Fatalf("expected unrelated user trust entry to remain, got: %s", string(gotConfig))
	}

	// Verify Antigravity hooks.json removed tako-status and kept custom-user-bundle.
	gotAgy, err := os.ReadFile(agyHooksPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(gotAgy), "tako-status") {
		t.Fatalf("expected tako-status bundle to be removed, got: %s", string(gotAgy))
	}
	if !strings.Contains(string(gotAgy), "custom-user-bundle") {
		t.Fatalf("expected unrelated Antigravity bundle to remain, got: %s", string(gotAgy))
	}

	// Verify hooks dir and trust cache were removed.
	if _, err := os.Stat(cachePath); !os.IsNotExist(err) {
		t.Fatalf("expected trust cache to be removed, stat err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(takoHome, "hooks")); !os.IsNotExist(err) {
		t.Fatalf("expected hooks dir to be removed, stat err=%v", err)
	}
}
