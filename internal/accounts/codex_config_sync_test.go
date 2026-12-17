package accounts

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func TestCodexConfigSyncMergesChangesAndPreservesConflicts(t *testing.T) {
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	system := filepath.Join(root, ".codex")
	if err := os.Mkdir(system, 0700); err != nil {
		t.Fatal(err)
	}
	systemPath := filepath.Join(system, "config.toml")
	initial := "# user comment\nmodel = 'old'\napproval_policy = 'ask'\n[tui]\ntheme = 'dark'\n[projects.'/safe']\ntrust_level = 'trusted'\n"
	if err := os.WriteFile(systemPath, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(system, "auth.json"), codexTestAuth("test"), 0600); err != nil {
		t.Fatal(err)
	}
	db, err := storage.Open(filepath.Join(root, "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := NewService(db.SQL, filepath.Join(root, "homes"))
	acc, err := s.ImportCodexCredentials(context.Background(), "", system)
	if err != nil {
		t.Fatal(err)
	}
	runtimePath := filepath.Join(acc.HomePath, "config.toml")
	runtime, err := os.ReadFile(runtimePath)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(runtimePath, []byte(strings.Replace(string(runtime), "model = 'old'", "model = 'runtime'", 1)), 0600); err != nil {
		t.Fatal(err)
	}
	systemText := strings.Replace(initial, "theme = 'dark'", "theme = 'light'", 1)
	if err = os.WriteFile(systemPath, []byte(systemText), 0600); err != nil {
		t.Fatal(err)
	}
	if err = s.SyncCodexConfig(acc.HomePath); err != nil {
		t.Fatal(err)
	}
	_, global, err := readCodexConfig(systemPath)
	if err != nil {
		t.Fatal(err)
	}
	_, local, err := readCodexConfig(runtimePath)
	if err != nil {
		t.Fatal(err)
	}
	if global["model"] != "runtime" || local["model"] != "runtime" {
		t.Fatal("runtime model was not promoted")
	}
	if global["tui"].(map[string]any)["theme"] != "light" || local["tui"].(map[string]any)["theme"] != "light" {
		t.Fatal("system theme was not mirrored")
	}
	globalRaw, _ := os.ReadFile(systemPath)
	if !strings.Contains(string(globalRaw), "# user comment") || !strings.Contains(string(globalRaw), "trust_level = 'trusted'") {
		t.Fatal("unrelated system config was changed")
	}
	// Concurrent edits to the same setting must remain on their respective sides.
	if err = os.WriteFile(systemPath, []byte(strings.Replace(string(globalRaw), `model = 'runtime'`, `model = 'system'`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	runtime, _ = os.ReadFile(runtimePath)
	if err = os.WriteFile(runtimePath, []byte(strings.Replace(string(runtime), "model = 'runtime'", "model = 'local'", 1)), 0600); err != nil {
		t.Fatal(err)
	}
	if err = s.SyncCodexConfig(acc.HomePath); err != nil {
		t.Fatal(err)
	}
	_, global, _ = readCodexConfig(systemPath)
	_, local, _ = readCodexConfig(runtimePath)
	if global["model"] != "system" || local["model"] != "local" {
		t.Fatalf("conflict lost: %v %v", global["model"], local["model"])
	}
}

func TestCodexConfigSyncRefusesAmbiguousAssignments(t *testing.T) {
	value := codexSetting{Present: true, Value: []byte(`"new"`)}
	for _, input := range []string{"model = 'old' # keep this comment\n", "model = '''old\nvalue'''\n"} {
		if _, err := editCodexSetting([]byte(input), "model", value, true); err == nil {
			t.Fatalf("accepted ambiguous config %q", input)
		}
	}
}

func TestCodexConfigSyncRefusesLinkedConfig(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "actual.toml")
	link := filepath.Join(root, "config.toml")
	if err := os.WriteFile(target, []byte("model = 'old'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, _, err := readCodexConfig(link); err == nil {
		t.Fatal("accepted a linked config")
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != "model = 'old'\n" {
		t.Fatal("linked target changed")
	}
}
